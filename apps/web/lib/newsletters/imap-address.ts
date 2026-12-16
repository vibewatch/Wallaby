import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { resolvePublicAddresses, type AddressResolver } from "@wallaby/extractor";

const systemResolver: AddressResolver = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map(({ address }) => address);

export function privateHostsAllowed(): boolean {
  return ["1", "true", "yes", "on"].includes(process.env.WALLABY_IMAP_ALLOW_PRIVATE_HOSTS?.trim().toLowerCase() ?? "");
}

/**
 * The address to connect to. Like article fetching, only public addresses are allowed unless the
 * operator sets `WALLABY_IMAP_ALLOW_PRIVATE_HOSTS` (for a mail server on the same network). The host
 * is resolved once, every address it names is checked, and the connection goes to a checked
 * address, so a second DNS answer cannot redirect it (DNS rebinding).
 */
export async function imapAddress(host: string, resolve: AddressResolver = systemResolver): Promise<string> {
  if (isIP(host)) {
    if (!privateHostsAllowed()) await resolvePublicAddresses(host, resolve);
    return host;
  }
  const addresses = privateHostsAllowed() ? await resolve(host) : await resolvePublicAddresses(host, resolve);
  if (!addresses.length) throw new TypeError(`Hostname did not resolve: ${host}`);
  return addresses[0];
}
