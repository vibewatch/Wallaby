import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { setTimeout as wait } from "node:timers/promises";

import { Prisma, type NewsletterInbox } from "@prisma/client";
import { assertPublicUrl } from "@wallaby/extractor";
import { ImapFlow } from "imapflow";

import { db } from "@/lib/db";
import { connectTags, finalizeEntryCreation, hashUrl, readingTime } from "@/lib/entries";
import { getExtractor } from "@/lib/extractor";
import { newsletterUrl } from "@/lib/local-sources";
import { parseNewsletter, senderAllowed, type Newsletter } from "@/lib/newsletters/message";
import { decryptSecret, encryptSecret } from "@/lib/secret-box";
import { escapeHtml, parseTags, stripHtml } from "@/lib/text";
import { guessTextLanguage } from "@/lib/text-language";

export const NEWSLETTER_CHECK_INTERVAL_MS = 15 * 60 * 1_000;
const MAXIMUM_BACKOFF_MS = 6 * 60 * 60 * 1_000;
const MAXIMUM_MESSAGES_PER_CHECK = 50;
const MAXIMUM_MESSAGE_BYTES = 10 * 1024 * 1024;
const CHECK_LEASE_MS = 10 * 60 * 1_000;
/** Set on messages Wallaby leaves in the inbox (a sender not on the allow-list, an oversized mail), so they are not read again. */
export const SKIPPED_KEYWORD = "$WallabySkipped";

export type NewsletterInboxInput = {
  host: string;
  port: number;
  tls: boolean;
  username: string;
  /** Required for a new inbox; left empty, an existing inbox keeps its password. */
  password?: string;
  importedFolder?: string;
  allowedSenders?: string[] | string;
  tags?: string[] | string;
};

export class NewsletterInboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NewsletterInboxError";
  }
}

function list(value: string[] | string | undefined): string[] {
  const items = Array.isArray(value) ? value : (value ?? "").split(/[\s,;]+/);
  return [...new Set(items.map((item) => item.trim().toLowerCase()).filter(Boolean))].slice(0, 200);
}

/** Saves the reader's mailbox. The password is encrypted with the site-credentials key and never returned. */
export async function saveNewsletterInbox(userId: string, input: NewsletterInboxInput): Promise<NewsletterInbox> {
  const host = input.host.trim().toLowerCase();
  if (!/^[a-z0-9.-]{1,253}$/.test(host) && !isIP(host)) throw new NewsletterInboxError("Enter the mail server's host name, such as imap.example.com");
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65_535) throw new NewsletterInboxError("Enter a port from 1 to 65535");
  const username = input.username.trim();
  if (!username || username.length > 320) throw new NewsletterInboxError("Enter the mailbox's username");
  const importedFolder = (input.importedFolder ?? "").trim() || "Imported";
  if (importedFolder.length > 200 || /[\r\n*%]/.test(importedFolder) || importedFolder.toUpperCase() === "INBOX") throw new NewsletterInboxError("Choose another folder for imported newsletters");
  const existing = await db.newsletterInbox.findUnique({ where: { userId }, select: { encryptedPassword: true } });
  const password = input.password ?? "";
  if (!password && !existing) throw new NewsletterInboxError("Enter the mailbox's password");
  const data = {
    host,
    port: input.port,
    tls: input.tls,
    username,
    encryptedPassword: password ? encryptSecret(password) : existing!.encryptedPassword,
    importedFolder,
    allowedSenders: list(input.allowedSenders),
    tags: parseTags(input.tags),
    // Check the new settings on the worker's next pass.
    nextCheckAt: new Date(),
    failures: 0,
    error: null,
  };
  return db.newsletterInbox.upsert({ where: { userId }, create: { userId, ...data }, update: data });
}

export function serializeInbox(inbox: NewsletterInbox) {
  const strings = (value: Prisma.JsonValue) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return {
    host: inbox.host,
    port: inbox.port,
    tls: inbox.tls,
    username: inbox.username,
    importedFolder: inbox.importedFolder,
    allowedSenders: strings(inbox.allowedSenders),
    tags: strings(inbox.tags),
    lastCheckedAt: inbox.lastCheckedAt?.toISOString() ?? null,
    nextCheckAt: inbox.nextCheckAt.toISOString(),
    error: inbox.error,
  };
}

/**
 * The address to connect to. Like article fetching, only public addresses are allowed unless the
 * operator sets `WALLABY_IMAP_ALLOW_PRIVATE_HOSTS` (for a mail server on the same network). The
 * connection goes to the address checked here, so a second DNS answer cannot redirect it.
 */
async function imapAddress(host: string): Promise<string> {
  if (["1", "true", "yes", "on"].includes(process.env.WALLABY_IMAP_ALLOW_PRIVATE_HOSTS?.trim().toLowerCase() ?? "")) {
    return isIP(host) ? host : (await lookup(host)).address;
  }
  await assertPublicUrl(new URL(`https://${isIP(host) === 6 ? `[${host}]` : host}/`));
  return isIP(host) ? host : (await lookup(host)).address;
}

/** What the reader is told when a check fails. Never includes credentials. */
function failureMessage(error: unknown): string {
  const failure = error as { authenticationFailed?: boolean; code?: string; responseText?: string; message?: string };
  if (failure?.authenticationFailed) return "The mail server refused the username or password";
  if (failure?.code === "ENOTFOUND") return "The mail server's host name could not be found";
  if (failure?.code === "ECONNREFUSED" || failure?.code === "ETIMEDOUT") return "The mail server could not be reached";
  if (failure?.code === "NoConnection" || failure?.code === "ClosedAfterConnectText") return "The mail server closed the connection";
  if (error instanceof NewsletterInboxError || error instanceof TypeError) return error.message;
  return (failure?.responseText || failure?.message || "The mailbox could not be checked").slice(0, 300);
}

/** Saves one newsletter, once per Message-ID. Returns null when it was already saved. */
export async function saveNewsletter(userId: string, newsletter: Newsletter, tags: string[], fallbackId: string): Promise<string | null> {
  const url = newsletterUrl(newsletter.messageId || fallbackId);
  const urlHash = hashUrl(url);
  if (await db.entry.findUnique({ where: { userId_urlHash: { userId, urlHash } }, select: { id: true } })) return null;
  let content: string;
  // The same sanitizer as every saved article.
  try { content = getExtractor().cleanupHtml(newsletter.html, url); }
  catch {
    const text = stripHtml(newsletter.html);
    content = text ? `<p>${escapeHtml(text)}</p>` : "";
  }
  const text = stripHtml(content);
  try {
    const entry = await db.entry.create({
      data: {
        userId,
        uid: randomBytes(12).toString("base64url").slice(0, 23),
        title: newsletter.subject.slice(0, 1_000),
        url,
        givenUrl: url,
        urlHash,
        content,
        summary: text.length > 250 ? `${text.slice(0, 250).replace(/\s+\S*$/, "")} …` : text,
        publishedAt: newsletter.date,
        publishedBy: [newsletter.sender.name || newsletter.sender.address],
        // The sender is the source: rules can match `domainName = "news@example.com"`.
        domainName: newsletter.sender.address,
        mimeType: "text/html",
        language: guessTextLanguage(text),
        readingTime: readingTime(text),
        tags: { connectOrCreate: connectTags(userId, tags) },
      },
      select: { id: true },
    });
    await finalizeEntryCreation(userId, entry.id);
    return entry.id;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  }
}

async function ensureFolder(client: ImapFlow, folder: string): Promise<void> {
  const folders = await client.list();
  if (folders.some((mailbox) => mailbox.path === folder)) return;
  await client.mailboxCreate(folder);
}

export type InboxCheckResult = { imported: number; duplicates: number; skipped: number };

/**
 * Reads the inbox: each message from an allowed sender is saved (once per Message-ID) and moved to
 * the imported folder; others are marked so they are not read again and left where they are.
 */
async function importFromMailbox(inbox: NewsletterInbox): Promise<InboxCheckResult> {
  const client = new ImapFlow({
    host: await imapAddress(inbox.host),
    servername: isIP(inbox.host) ? undefined : inbox.host,
    port: inbox.port,
    secure: inbox.tls,
    auth: { user: inbox.username, pass: decryptSecret(inbox.encryptedPassword) },
    // ImapFlow's logger would record the protocol exchange; nothing about the mailbox is logged.
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 120_000,
    clientInfo: { name: "Wallaby" },
  });
  client.on("error", () => undefined);
  const allowed = Array.isArray(inbox.allowedSenders) ? inbox.allowedSenders.filter((item): item is string => typeof item === "string") : [];
  const tags = Array.isArray(inbox.tags) ? inbox.tags.filter((item): item is string => typeof item === "string") : [];
  const result: InboxCheckResult = { imported: 0, duplicates: 0, skipped: 0 };
  await client.connect();
  try {
    await ensureFolder(client, inbox.importedFolder);
    const lock = await client.getMailboxLock("INBOX");
    try {
      const uids = (await client.search({ unKeyword: SKIPPED_KEYWORD }, { uid: true })) || [];
      for (const uid of uids.slice(0, MAXIMUM_MESSAGES_PER_CHECK)) {
        const range = String(uid);
        const header = await client.fetchOne(range, { size: true }, { uid: true });
        const message = header && (header.size ?? 0) <= MAXIMUM_MESSAGE_BYTES ? await client.fetchOne(range, { source: true }, { uid: true }) : null;
        const newsletter = message && message.source ? await parseNewsletter(message.source) : null;
        if (!message || !newsletter || !senderAllowed(newsletter.sender.address, allowed)) {
          await client.messageFlagsAdd(range, [SKIPPED_KEYWORD], { uid: true });
          result.skipped += 1;
          continue;
        }
        const saved = await saveNewsletter(inbox.userId, newsletter, tags, `${inbox.host}/${uid}/${message.source!.length}`);
        if (saved) result.imported += 1;
        else result.duplicates += 1;
        await client.messageMove(range, inbox.importedFolder, { uid: true });
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
  return result;
}

/** Checks one inbox now and records the outcome on it; a failing inbox is retried less and less often. */
export async function checkNewsletterInbox(inbox: NewsletterInbox, options: { now?: Date } = {}): Promise<{ inbox: NewsletterInbox; result: InboxCheckResult | null }> {
  const now = options.now ?? new Date();
  try {
    const result = await importFromMailbox(inbox);
    const updated = await db.newsletterInbox.update({ where: { id: inbox.id }, data: { lastCheckedAt: now, nextCheckAt: new Date(now.getTime() + NEWSLETTER_CHECK_INTERVAL_MS), failures: 0, error: null } });
    return { inbox: updated, result };
  } catch (error) {
    const failures = inbox.failures + 1;
    const updated = await db.newsletterInbox.update({
      where: { id: inbox.id },
      data: { failures, error: failureMessage(error), nextCheckAt: new Date(now.getTime() + Math.min(MAXIMUM_BACKOFF_MS, NEWSLETTER_CHECK_INTERVAL_MS * 2 ** (failures - 1))) },
    });
    return { inbox: updated, result: null };
  }
}

export async function checkDueNewsletterInboxes(options: { now?: Date; limit?: number } = {}): Promise<number> {
  const now = options.now ?? new Date();
  const due = await db.newsletterInbox.findMany({ where: { nextCheckAt: { lte: now } }, orderBy: { nextCheckAt: "asc" }, take: options.limit ?? 10 });
  let checked = 0;
  for (const inbox of due) {
    const claimed = await db.newsletterInbox.updateMany({ where: { id: inbox.id, nextCheckAt: inbox.nextCheckAt }, data: { nextCheckAt: new Date(now.getTime() + CHECK_LEASE_MS) } });
    if (claimed.count !== 1) continue;
    await checkNewsletterInbox(inbox, { now });
    checked += 1;
  }
  return checked;
}

export async function runNewsletterWorker(options: { once?: boolean; signal?: AbortSignal; pollMs?: number } = {}): Promise<number> {
  let checked = 0;
  while (!options.signal?.aborted) {
    try {
      checked += await checkDueNewsletterInboxes();
    } catch (error) {
      console.error(JSON.stringify({ level: "error", event: "newsletters.check_failed", service: "wallaby", errorType: error instanceof Error ? error.name : "UnknownError", timestamp: new Date().toISOString() }));
    }
    if (options.once) break;
    await wait(options.pollMs ?? 60_000, undefined, { signal: options.signal }).catch((error: unknown) => {
      if (!options.signal?.aborted) throw error;
    });
  }
  return checked;
}
