/**
 * Builds the throwaway instance the documentation's screenshots are taken from (see
 * scripts/docs/screenshots.ts and docs/USER_GUIDE.md). Never point it at a real instance.
 *
 *   DATABASE_URL=file:/tmp/wallaby-docs/wallaby.db WALLABY_DOCS_PASSWORD=… WALLABY_DOCS_TOKEN=wb_… \
 *     npx tsx scripts/docs/seed.ts reader        # the reader, on Pro, with an API token
 *   WALLABY_DOCS_URL=http://127.0.0.1:10050 WALLABY_DOCS_TOKEN=wb_… npx tsx scripts/docs/seed.ts content
 *
 * `content` goes through the running server's API, so the articles take the same path as saved
 * ones, and makes a summary, an answer, a translation, and an audio overview with the configured
 * AI provider (a few cents).
 */
import { createHash } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { docsArticles, docsHighlights } from "./articles";

const phase = process.argv[2];
const token = process.env.WALLABY_DOCS_TOKEN ?? "";
if (token.length < 20) throw new Error("Set WALLABY_DOCS_TOKEN to an API token of at least 20 characters");

async function seedReader() {
  if (!process.env.DATABASE_URL?.startsWith("file:")) throw new Error("The docs seed only writes to a local SQLite database");
  const password = process.env.WALLABY_DOCS_PASSWORD ?? "";
  if (password.length < 12) throw new Error("Set WALLABY_DOCS_PASSWORD (at least 12 characters)");
  const db = new PrismaClient();
  try {
    const user = await db.user.create({
      data: { username: "reader", name: "Alex Reader", email: "reader@example.test", role: "ADMIN", passwordHash: await hash(password, 12), preference: { create: {} } },
    });
    await db.subscription.create({ data: { userId: user.id, plan: "pro", status: "active", source: "admin" } });
    await db.apiToken.create({ data: { userId: user.id, name: "Phone", tokenHash: createHash("sha256").update(token).digest("hex") } });
    console.info(`Created ${user.username} on Pro with an API token`);
  } finally {
    await db.$disconnect();
  }
}

const base = (process.env.WALLABY_DOCS_URL ?? "http://127.0.0.1:10050").replace(/\/$/, "");
async function api<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}/api${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

async function waitForArtifact(id: string) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const body = await api<{ artifact?: { status: string; error?: string }; status?: string; error?: string }>("GET", `/ai/artifacts/${id}`);
    const artifact = body.artifact ?? (body as { status: string; error?: string });
    if (artifact.status === "ready") return;
    if (artifact.status === "failed") throw new Error(`Artifact ${id} failed: ${artifact.error}`);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  throw new Error(`Artifact ${id} is still pending`);
}

async function seedContent() {
  const ids: Record<string, string> = {};
  // Oldest first, so the library lists them in the order written.
  for (const article of [...docsArticles].reverse()) {
    const entry = await api<{ id: string }>("POST", "/entries", {
      url: `https://${article.domain}/${article.slug}`,
      title: article.title,
      tags: article.tags,
      starred: article.starred ?? false,
      archived: article.archived ?? false,
      content: `<article>${article.paragraphs.map((text) => `<p>${text}</p>`).join("")}</article>`,
    });
    ids[article.slug] = entry.id;
  }
  for (const highlight of docsHighlights) {
    await api("POST", `/entries/${ids[highlight.slug]}/annotations`, { quote: highlight.quote, text: highlight.note, color: highlight.color });
  }
  for (const slug of ["sleep", "harbor"]) await api("POST", "/listen-queue", { entryId: ids[slug] });
  await api("POST", `/entries/${ids["stand-up"]}/progress`, { progress: 0.4 });

  await api("POST", `/entries/${ids.batteries}/summary`);
  const answer = await fetch(`${base}/api/ai/ask`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ entryId: ids.batteries, question: "Does fast charging damage my battery?" }),
  });
  await answer.text();
  const translation = await api<{ artifact?: { id: string }; id?: string }>("POST", "/ai/artifacts", { kind: "translation", entryId: ids.batteries, language: "zh-CN" });
  const overview = await api<{ artifact?: { id: string }; id?: string }>("POST", "/ai/artifacts", { kind: "audio_overview", entryId: ids.batteries });
  for (const artifact of [translation, overview]) await waitForArtifact((artifact.artifact ?? artifact).id!);
  console.info(`Saved ${docsArticles.length} articles, ${docsHighlights.length} highlights, a queue, and Studio results`);
  console.info(JSON.stringify(ids));
}

if (phase === "reader") await seedReader();
else if (phase === "content") await seedContent();
else throw new Error("Usage: seed.ts reader | content");
