// A forward proxy, local to this process, that headless Chromium must send all its traffic through.
//
// Why a proxy and not only `context.route`: the route handler vets a URL, but Chromium then
// resolves the host again itself, so a DNS server that answers differently the second time (DNS
// rebinding) can steer the connection to an internal address. Requests the handler never sees
// (WebSockets, service-worker fetches, anything Playwright does not intercept) are not vetted at
// all. Behind this proxy Chromium does no DNS of its own for web traffic: the proxy resolves each
// host once, checks every address with the same rule the fetcher uses (`resolvePublicAddresses` /
// `assertPublicAddress`), and connects to that vetted address — never to the name a second time.
// `--host-resolver-rules` pinning was the alternative; it fixes only the page's own host, while the
// proxy covers every host a page reaches, at connect time.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { connect as netConnect, type AddressInfo, type Socket } from "node:net";
import type { Duplex } from "node:stream";

import { resolvePublicAddresses, type AddressResolver } from "./url";

export interface PublicProxy {
  /** `http://127.0.0.1:<port>`, for Chromium's `--proxy-server`. */
  server: string;
  /** Random per-proxy credentials, so other local processes cannot borrow it. */
  username: string;
  password: string;
  close(): Promise<void>;
}

export interface PublicProxyOptions {
  /** For tests: stands in for DNS. */
  resolve?: AddressResolver;
  /** For tests: opens the connection to a vetted address. */
  connect?: (address: string, port: number) => Socket;
}

const IDLE_TIMEOUT_MS = 60_000;

let refusalListener: ((host: string) => void) | null = null;

/** Called with the host each time the proxy refuses one that isn't public, so the app can log and count it. */
export function onBrowserProxyRefusal(listener: ((host: string) => void) | null): void {
  refusalListener = listener;
}

function refused(host: string): void {
  try { refusalListener?.(host); } catch { /* a listener's failure never affects the proxy */ }
}
// Hop-by-hop headers (RFC 9110 §7.6.1) and the proxy's own credentials are not forwarded.
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authorization", "proxy-authenticate", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);

export async function startPublicProxy(options: PublicProxyOptions = {}): Promise<PublicProxy> {
  const username = "wallaby";
  const password = randomBytes(24).toString("base64url");
  const expected = Buffer.from(`Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`);
  const dial = options.connect ?? ((address: string, port: number) => netConnect({ host: address, port }));

  const authorized = (headers: IncomingHttpHeaders): boolean => {
    const offered = Buffer.from(headers["proxy-authorization"] ?? "");
    return offered.length === expected.length && timingSafeEqual(offered, expected);
  };

  /** The first vetted address of a host, or null when any of its addresses is not public. */
  const vet = async (hostname: string): Promise<string | null> => {
    try {
      return (await resolvePublicAddresses(hostname, options.resolve))[0];
    } catch {
      return null;
    }
  };

  const server = createServer((request, response) => void forward(request, response));
  const sockets = new Set<Duplex>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  // Plain HTTP: the request line carries the absolute URL.
  async function forward(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let target: URL;
    try {
      target = new URL(request.url ?? "");
      if (target.protocol !== "http:") throw new TypeError("Not an http URL");
    } catch {
      response.writeHead(400, { "content-length": "0" }).end();
      return;
    }
    if (!authorized(request.headers)) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="wallaby"', "content-length": "0" }).end();
      return;
    }
    const address = await vet(target.hostname);
    if (!address) {
      refused(target.hostname);
      response.writeHead(403, { "content-length": "0" }).end();
      return;
    }
    const port = Number(target.port || 80);
    const headers: IncomingHttpHeaders = {};
    for (const [name, value] of Object.entries(request.headers)) if (!HOP_BY_HOP.has(name)) headers[name] = value;
    headers.host = target.host;
    const outgoing = httpRequest({
      method: request.method,
      path: `${target.pathname}${target.search}`,
      headers,
      // No agent: with one, Node would open its own connection to the name and ignore this.
      createConnection: () => dial(address, port),
    }, (upstream) => {
      const replyHeaders: IncomingHttpHeaders = {};
      for (const [name, value] of Object.entries(upstream.headers)) if (!HOP_BY_HOP.has(name)) replyHeaders[name] = value;
      response.writeHead(upstream.statusCode ?? 502, replyHeaders);
      upstream.pipe(response);
    });
    outgoing.setTimeout(IDLE_TIMEOUT_MS, () => outgoing.destroy());
    outgoing.on("error", () => {
      if (!response.headersSent) response.writeHead(502, { "content-length": "0" }).end();
      else response.destroy();
    });
    request.pipe(outgoing);
  }

  // HTTPS and WebSockets: `CONNECT host:port` opens a tunnel.
  server.on("connect", (request: IncomingMessage, client: Duplex, head: Buffer) => {
    client.on("error", () => client.destroy());
    const reply = (status: string, extra = "") => client.end(`HTTP/1.1 ${status}\r\n${extra}content-length: 0\r\n\r\n`);
    void (async () => {
      // `host:port` or `[v6]:port`; URL parsing would drop a default port such as 80.
      const target = /^(\[[0-9a-fA-F:.]+\]|[^\s:/@[\]]+):(\d{1,5})$/.exec(request.url ?? "");
      const port = Number(target?.[2]);
      if (!target || port < 1 || port > 65_535) return reply("400 Bad Request");
      if (!authorized(request.headers)) return reply("407 Proxy Authentication Required", 'proxy-authenticate: Basic realm="wallaby"\r\n');
      const address = await vet(target[1]);
      if (!address) {
        refused(target[1]);
        return reply("403 Forbidden");
      }
      let upstream: Socket;
      try {
        upstream = dial(address, port);
      } catch {
        return reply("502 Bad Gateway");
      }
      let established = false;
      upstream.setTimeout(IDLE_TIMEOUT_MS, () => upstream.destroy());
      upstream.on("error", () => {
        if (!established) reply("502 Bad Gateway");
        else client.destroy();
      });
      upstream.on("close", () => client.destroy());
      client.on("close", () => upstream.destroy());
      upstream.once("connect", () => {
        established = true;
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
    })();
  });

  server.on("clientError", (_error, socket) => socket.destroy());
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => done());
  });
  const { port } = server.address() as AddressInfo;

  return {
    server: `http://127.0.0.1:${port}`,
    username,
    password,
    close: () => new Promise<void>((done) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => done());
    }),
  };
}
