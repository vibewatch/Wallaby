/** The parts of Hoodiecrow, the in-process IMAP test server, that the newsletter tests use. */
declare module "hoodiecrow-imap" {
  import type { Server } from "node:net";

  type StoredMessage = { raw: string; flags?: string[]; internaldate?: string };
  type StoredMailbox = { messages?: StoredMessage[]; folders?: Record<string, StoredMailbox>; separator?: string; [key: string]: unknown };
  type HoodiecrowServer = Server & { getMailbox(path: string): (StoredMailbox & { messages: StoredMessage[] }) | null | undefined };

  export default function hoodiecrow(options?: {
    plugins?: string[];
    users?: Record<string, { password: string }>;
    storage?: Record<string, StoredMailbox>;
    debug?: boolean;
  }): HoodiecrowServer;
}
