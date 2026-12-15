import { createServer, request as httpRequest, type Server } from "node:http";
import { connect as netConnect, type AddressInfo, type Socket } from "node:net";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { startPublicProxy, type PublicProxy } from "../src/browser-proxy";

// Names a fake DNS server answers: one public, one that rebinds to loopback, one to the cloud metadata address.
const records: Record<string, string[]> = {
  "public.test": ["93.184.216.34"],
  "rebind.test": ["127.0.0.1"],
  "metadata.test": ["169.254.169.254"],
  "mixed.test": ["93.184.216.34", "10.0.0.5"],
};
const resolve = async (hostname: string) => records[hostname] ?? [];

let upstream: Server;
let upstreamPort: number;
let proxy: PublicProxy;
// Where the proxy asked to connect. Tests have no public host, so an allowed connection is sent to
// the local upstream instead; the address the proxy chose is what matters.
let dialed: { address: string; port: number }[] = [];
const connect = (address: string, port: number): Socket => {
  dialed.push({ address, port });
  return netConnect(upstreamPort, "127.0.0.1");
};

beforeAll(async () => {
  upstream = createServer((request, response) => {
    response.setHeader("content-type", "text/plain");
    response.end(`${request.method} ${request.url} host=${request.headers.host} proxy-auth=${request.headers["proxy-authorization"] ?? "none"}`);
  });
  await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
  upstreamPort = (upstream.address() as AddressInfo).port;
  proxy = await startPublicProxy({ resolve, connect });
});

afterAll(async () => {
  await proxy?.close();
  await new Promise<void>((done) => upstream.close(() => done()));
});

afterEach(() => {
  dialed = [];
});

function proxyPort(): number {
  return Number(new URL(proxy.server).port);
}

function authorization(username = proxy.username, password = proxy.password): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

/** Sends a CONNECT and returns the proxy's status line, and the socket for tunnelling. */
function connectThrough(target: string, auth: string | null = authorization()): Promise<{ status: number; socket: Socket }> {
  return new Promise((done, fail) => {
    const socket = netConnect(proxyPort(), "127.0.0.1", () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ""}\r\n`);
    });
    let buffer = "";
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.off("data", onData);
      done({ status: Number(buffer.split(" ")[1]), socket });
    };
    socket.on("data", onData);
    socket.on("error", fail);
  });
}

/** Sends a plain-HTTP proxy request (absolute-form URL). */
function getThrough(url: string, auth: string | null = authorization()): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const request = httpRequest({
      host: "127.0.0.1",
      port: proxyPort(),
      path: url,
      headers: { host: url.startsWith("/") ? "127.0.0.1" : new URL(url).host, ...(auth ? { "proxy-authorization": auth } : {}) },
      agent: false,
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => done({ status: response.statusCode ?? 0, body }));
    });
    request.on("error", fail);
    request.end();
  });
}

describe("startPublicProxy", () => {
  it("listens on loopback only, on a port of its own", () => {
    const url = new URL(proxy.server);
    expect(url.hostname).toBe("127.0.0.1");
    expect(proxyPort()).toBeGreaterThan(0);
  });

  it("refuses CONNECT tunnels to private addresses, named or literal", async () => {
    for (const target of ["rebind.test:443", "metadata.test:80", "mixed.test:443", "127.0.0.1:443", "[::1]:443", "10.1.2.3:22", "localhost:80", "unknown.test:443"]) {
      const { status, socket } = await connectThrough(target);
      socket.destroy();
      expect(status, target).toBe(403);
    }
    expect(dialed).toEqual([]);
  });

  it("tunnels to a public host by the address it vetted, not by a second lookup", async () => {
    const { status, socket } = await connectThrough("public.test:443");
    expect(status).toBe(200);
    expect(dialed).toEqual([{ address: "93.184.216.34", port: 443 }]);
    // The tunnel carries bytes both ways.
    const reply = await new Promise<string>((done) => {
      let text = "";
      socket.on("data", (chunk) => { text += chunk.toString("utf8"); if (text.includes("host=")) done(text); });
      socket.write("GET /tunnelled HTTP/1.1\r\nHost: public.test\r\nConnection: close\r\n\r\n");
    });
    socket.destroy();
    expect(reply).toContain("GET /tunnelled host=public.test");
  });

  it("refuses plain-HTTP requests to private addresses", async () => {
    for (const url of ["http://rebind.test/secret", "http://127.0.0.1/secret", "http://169.254.169.254/latest/meta-data/"]) {
      expect((await getThrough(url)).status, url).toBe(403);
    }
    expect(dialed).toEqual([]);
  });

  it("forwards plain-HTTP requests to a public host without its own credentials", async () => {
    const { status, body } = await getThrough("http://public.test/page?x=1");
    expect(status).toBe(200);
    expect(body).toBe("GET /page?x=1 host=public.test proxy-auth=none");
    expect(dialed).toEqual([{ address: "93.184.216.34", port: 80 }]);
  });

  it("asks for its credentials, so other local processes cannot use it", async () => {
    const tunnel = await connectThrough("public.test:443", null);
    tunnel.socket.destroy();
    expect(tunnel.status).toBe(407);
    const wrong = await connectThrough("public.test:443", authorization(proxy.username, "wrong"));
    wrong.socket.destroy();
    expect(wrong.status).toBe(407);
    expect((await getThrough("http://public.test/", null)).status).toBe(407);
    expect(dialed).toEqual([]);
  });

  it("answers requests that are not proxy requests with 400", async () => {
    expect((await getThrough("/not-absolute")).status).toBe(400);
    expect((await getThrough("ftp://public.test/file")).status).toBe(400);
  });
});
