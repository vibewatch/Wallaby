import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import imapkit from "imapkit";
import { ImapFlow } from "imapflow";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("../..", import.meta.url).pathname;
const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const saved: Record<string, string | undefined> = {};
let directory: string;
let db: typeof import("@/lib/db").db;
let inboxes: typeof import("@/lib/newsletters/inbox");
let userId: string;
let server: ReturnType<typeof imapkit> | undefined;

function mail({ id, from, subject, html }: { id?: string; from: string; subject: string; html: string }): string {
  return [
    `From: ${from}`,
    "To: reader@example.test",
    `Subject: ${subject}`,
    "Date: Mon, 14 Dec 2026 07:00:00 +0000",
    ...(id ? [`Message-ID: <${id}>`] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/html; charset="utf-8"',
    "",
    html,
    "",
  ].join("\r\n");
}

const issue = (number: number) => `<html><body>
  <div style="display:none">Preheader you never see</div>
  <p><a href="https://harbour.example/issues/${number}?view=web">View this email in your browser</a></p>
  <h1>Harbour Weekly ${number}</h1>
  <p>${"The tide came in over the harbour wall this week, and the pilots were busy. ".repeat(8)}</p>
  <p>Read <a href="https://harbour.example/story">the full story</a> on our site.</p>
  <img src="https://harbour.example/chart.png" alt="Tide chart" width="600">
  <img src="https://list.example/open/abc123.gif" width="1" height="1" alt="">
  <img src="https://track.example/pixel?id=42" alt="">
  <table><tr><td>You are receiving this because you subscribed. <a href="https://harbour.example/unsubscribe?u=1">Unsubscribe</a> · <a href="https://harbour.example/prefs">Manage preferences</a></td></tr></table>
</body></html>`;

async function startServer(messages: string[]) {
  server = imapkit({
    plugins: ["ID", "ENABLE", "IDLE", "UIDPLUS", "MOVE", "NAMESPACE", "SPECIAL-USE"],
    users: { "reader@example.test": { password: "mailbox-secret" } },
    storage: { INBOX: { messages: messages.map((raw) => ({ raw })) }, "": { separator: "/", folders: {} } },
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
}

/** Appends a message to the inbox over IMAP, as a mail server delivering it would. */
async function deliver(port: number, raw: string) {
  const client = new ImapFlow({ host: "127.0.0.1", port, secure: false, auth: { user: "reader@example.test", pass: "mailbox-secret" }, logger: false });
  await client.connect();
  await client.append("INBOX", raw);
  await client.logout();
}

beforeAll(async () => {
  directory = join(".test-runs", `newsletters-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "newsletters.db")}`;
  for (const [name, value] of Object.entries({ DATABASE_URL: databaseUrl, WALLABY_MEDIA_DIR: resolve(directory, "media"), SITE_CREDENTIALS_KEY: Buffer.alloc(32, 7).toString("base64") })) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  inboxes = await import("@/lib/newsletters/inbox");
  userId = (await db.user.create({ data: { username: `mail-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await new Promise((done) => server ? server.close(done) : done(undefined));
  server = undefined;
  await db.entry.deleteMany({ where: { userId } });
  await db.newsletterInbox.deleteMany({ where: { userId } });
  await db.taggingRule.deleteMany({ where: { userId } });
});

afterAll(async () => {
  await db?.$disconnect();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(directory, { recursive: true, force: true });
});

async function configure(port: number, extra: Partial<import("@/lib/newsletters/inbox").NewsletterInboxInput> = {}) {
  vi.stubEnv("WALLABY_IMAP_ALLOW_PRIVATE_HOSTS", "true");
  return inboxes.saveNewsletterInbox(userId, { host: "127.0.0.1", port, tls: false, username: "reader@example.test", password: "mailbox-secret", ...extra });
}

describe("newsletter inbox", () => {
  it("imports newsletters once, cleaned and tagged, and files them in the imported folder", async () => {
    await db.taggingRule.create({ data: { userId, rule: 'domainName = "editor@harbour.example"', tags: ["harbour"] } });
    const port = await startServer([
      mail({ id: "issue-1@harbour.example", from: "Harbour Weekly <editor@harbour.example>", subject: "Harbour Weekly 1", html: issue(1) }),
      mail({ id: "issue-2@harbour.example", from: "Harbour Weekly <editor@harbour.example>", subject: "Harbour Weekly 2", html: issue(2) }),
      // The same message delivered twice (a mailing-list copy) is one entry.
      mail({ id: "issue-2@harbour.example", from: "Harbour Weekly <editor@harbour.example>", subject: "Harbour Weekly 2", html: issue(2) }),
    ]);
    const inbox = await configure(port, { tags: "newsletter" });
    expect(inbox.encryptedPassword).not.toContain("mailbox-secret");

    const { inbox: checked, result } = await inboxes.checkNewsletterInbox(inbox);
    expect(checked.error).toBeNull();
    expect(result).toEqual({ imported: 2, duplicates: 1, skipped: 0 });
    const entries = await db.entry.findMany({ where: { userId }, include: { tags: true }, orderBy: { title: "asc" } });
    expect(entries.map((entry) => entry.title)).toEqual(["Harbour Weekly 1", "Harbour Weekly 2"]);
    const [first] = entries;
    expect(first).toMatchObject({ domainName: "editor@harbour.example", publishedBy: ["Harbour Weekly"], publishedAt: new Date("2026-12-14T07:00:00Z") });
    expect(first.tags.map((tag) => tag.label).sort()).toEqual(["harbour", "newsletter"]);
    expect(first.content).toContain("The tide came in over the harbour wall");
    expect(first.content).toContain("https://harbour.example/story");
    expect(first.content).toContain("https://harbour.example/chart.png");
    for (const removed of ["list.example/open", "track.example/pixel", "Unsubscribe", "Manage preferences", "View this email", "Preheader"]) expect(first.content).not.toContain(removed);

    // Everything read was moved out of the inbox.
    expect(server!.getMailbox("INBOX")?.messages).toHaveLength(0);
    expect(server!.getMailbox("Imported")?.messages).toHaveLength(3);

    // The same newsletter arriving again later is not saved twice.
    await deliver(port, mail({ id: "issue-1@harbour.example", from: "editor@harbour.example", subject: "Harbour Weekly 1 (resent)", html: issue(1) }));
    const again = await inboxes.checkNewsletterInbox(checked);
    expect(again.inbox.error).toBeNull();
    expect(again.result).toEqual({ imported: 0, duplicates: 1, skipped: 0 });
    expect(await db.entry.count({ where: { userId } })).toBe(2);
  });

  it("leaves mail from senders outside the allow-list in the inbox", async () => {
    const port = await startServer([
      mail({ id: "a@harbour.example", from: "editor@news.harbour.example", subject: "Allowed", html: issue(3) }),
      mail({ id: "b@elsewhere.example", from: "someone@elsewhere.example", subject: "Personal", html: "<p>Lunch on Friday?</p>" }),
    ]);
    const { result } = await inboxes.checkNewsletterInbox(await configure(port, { allowedSenders: "harbour.example" }));
    expect(result).toEqual({ imported: 1, duplicates: 0, skipped: 1 });
    expect((await db.entry.findMany({ where: { userId } })).map((entry) => entry.title)).toEqual(["Allowed"]);
    const left = server!.getMailbox("INBOX")?.messages ?? [];
    expect(left).toHaveLength(1);
    expect(left[0].flags).toContain(inboxes.SKIPPED_KEYWORD);
    // Not read again on the next check.
    expect((await inboxes.checkNewsletterInbox((await db.newsletterInbox.findUniqueOrThrow({ where: { userId } })))).result).toEqual({ imported: 0, duplicates: 0, skipped: 0 });
  });

  it("records a refused login without revealing the password, and backs off", async () => {
    const port = await startServer([]);
    const inbox = await configure(port, { password: "wrong-password" });
    const { inbox: failed, result } = await inboxes.checkNewsletterInbox(inbox, { now: new Date("2026-12-14T08:00:00Z") });
    expect(result).toBeNull();
    expect(failed.error).toBe("The mail server refused the username or password");
    expect(failed.nextCheckAt).toEqual(new Date("2026-12-14T08:15:00Z"));
    const again = await inboxes.checkNewsletterInbox(failed, { now: new Date("2026-12-14T08:15:00Z") });
    expect(again.inbox.nextCheckAt).toEqual(new Date("2026-12-14T08:45:00Z"));
    expect(JSON.stringify(inboxes.serializeInbox(again.inbox))).not.toContain("wrong-password");
  });

  it("refuses private mail servers unless the operator allows them", async () => {
    // Only the IMAP ports, so the setting can't probe other services.
    await expect(inboxes.saveNewsletterInbox(userId, { host: "imap.example.com", port: 22, tls: true, username: "reader@example.test", password: "mailbox-secret" })).rejects.toThrow("IMAP port");
    const inbox = await inboxes.saveNewsletterInbox(userId, { host: "127.0.0.1", port: 993, tls: false, username: "reader@example.test", password: "mailbox-secret" });
    const { inbox: failed } = await inboxes.checkNewsletterInbox(inbox);
    expect(failed.error).toMatch(/non-public/);
  });
});
