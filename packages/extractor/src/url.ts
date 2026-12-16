import { lookup } from "node:dns/promises";

import ipaddr from "ipaddr.js";

const blockedHostnames = new Set(["localhost", "localhost.localdomain", "metadata.google.internal"]);
// Only public unicast addresses may be fetched. Every other range ipaddr.js names (private, loopback,
// link-local, reserved, documentation, NAT64 and other IPv4-embedding forms, and any it adds later) is refused.
const PUBLIC_RANGE = "unicast";
/**
 * Public-looking addresses that are the hosting platform's own, never a website: Azure's WireServer
 * (the VM agent's endpoint, reachable from every Azure VM and its containers). More, such as the
 * server's own public address, come from WALLABY_FETCH_DENY_CIDRS (comma-separated CIDRs).
 */
const PLATFORM_RANGES = ["168.63.129.16/32"];
let deniedRanges: [ipaddr.IPv4 | ipaddr.IPv6, number][] | null = null;

function denied(): [ipaddr.IPv4 | ipaddr.IPv6, number][] {
  deniedRanges ??= [...PLATFORM_RANGES, ...(process.env.WALLABY_FETCH_DENY_CIDRS ?? "").split(",")]
    .map((range) => range.trim())
    .filter(Boolean)
    .map((range) => ipaddr.parseCIDR(range.includes("/") ? range : `${range}/${ipaddr.parse(range).kind() === "ipv4" ? 32 : 128}`));
  return deniedRanges;
}

export function normalizeUrl(input: string | URL): URL {
  if (input instanceof URL) return new URL(input);
  let value = input.trim();
  // Rewrite the feed: scheme before parsing. The WHATWG URL protocol setter is a
  // no-op when converting a non-special scheme (feed:) to a special one (https:),
  // so string replacement is the only reliable path.
  value = value.replace(/^feed:\/\//i, "https://");
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError(`Unsupported URL scheme: ${url.protocol}`);
  if (url.username || url.password) throw new TypeError("URLs containing credentials are not allowed");
  return url;
}

export async function assertPublicUrl(url: URL): Promise<void> {
  await resolvePublicAddresses(url.hostname);
}

/** Resolves every address of a host name (one lookup, all records). */
export type AddressResolver = (hostname: string) => Promise<string[]>;

const systemResolver: AddressResolver = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map(({ address }) => address);

/**
 * Resolves a host once and checks every address it names, returning them. Connect to one of the
 * returned addresses rather than the name: a second lookup could answer differently (DNS rebinding).
 */
export async function resolvePublicAddresses(hostname: string, resolve: AddressResolver = systemResolver): Promise<string[]> {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (blockedHostnames.has(host) || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw new TypeError(`Private hostname is not allowed: ${hostname}`);
  }

  const addresses = ipaddr.isValid(host) ? [host] : await resolve(host);
  if (!addresses.length) throw new TypeError(`Hostname did not resolve: ${hostname}`);

  for (const address of addresses) assertPublicAddress(address);
  return addresses;
}

/** The single rule for which resolved addresses Wallaby may connect to. */
export function assertPublicAddress(address: string): void {
  const parsed = ipaddr.parse(address);
  if (parsed.range() !== PUBLIC_RANGE || denied().some(([network, bits]) => parsed.kind() === network.kind() && parsed.match(network, bits))) {
    // The address stays out of the message: it reaches readers, and would tell them where an internal name points.
    throw new TypeError("URL resolves to a non-public address");
  }
}

export function absoluteUrl(value: string | null | undefined, base: URL): string | null {
  if (!value || /^data:/i.test(value)) return null;
  try {
    return new URL(value, base).toString();
  } catch {
    return null;
  }
}
