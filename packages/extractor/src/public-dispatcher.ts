import { lookup as systemLookup, type LookupAddress, type LookupAllOptions } from "node:dns";
import type { LookupFunction } from "node:net";

import { Agent } from "undici";

import { assertPublicAddress } from "./url";

type Resolver = (hostname: string, options: LookupAllOptions, callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;

/**
 * `assertPublicUrl` vets a hostname before each request, but the socket then
 * resolves it again. A DNS server that answers differently the second time
 * (DNS rebinding) could steer that connection to a private address, so the
 * connection's own lookup applies the same rule to the addresses it will use.
 */
export function createPublicLookup(resolve: Resolver = systemLookup): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, []);
      try {
        if (!addresses.length) throw new TypeError(`Hostname did not resolve: ${hostname}`);
        for (const { address } of addresses) assertPublicAddress(address);
      } catch (failure) {
        return callback(failure as NodeJS.ErrnoException, []);
      }
      if (options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

let dispatcher: Agent | undefined;

/**
 * A shared connection pool that only ever connects to public addresses. Response headers may
 * total 64 KiB, as browsers allow; some sites send more cookies and policies than undici's 16 KiB.
 */
export function publicDispatcher(): Agent {
  dispatcher ??= new Agent({ connect: { lookup: createPublicLookup() }, maxHeaderSize: 64 * 1024 });
  return dispatcher;
}
