/**
 * Measures how well "Ask my library" retrieval finds the paragraphs that answer the 20
 * evaluation questions in lib/ai/library-evaluation.ts, in a throwaway SQLite library of 100
 * articles. No AI provider is called. Results are recorded in docs/architecture/studio.md.
 *
 *   npm run eval:library -w @wallaby/web
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { articleHtml, evaluationArticles, fillerArticles, measureRecall } from "../lib/ai/library-evaluation";
import { workspacePath } from "../lib/workspace-path";

const webRoot = new URL("..", import.meta.url).pathname;
const directory = await mkdtemp(join(tmpdir(), "wallaby-library-eval-"));
process.env.DATABASE_URL = `file:${join(directory, "eval.db")}`;

try {
  await promisify(execFile)(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env } });
  const { db } = await import("../lib/db");
  const { retrieveLibraryParagraphs } = await import("../lib/ai/library");
  try {
    const userId = (await db.user.create({ data: { username: "evaluation", preference: { create: {} } } })).id;
    const ids: Record<string, string> = {};
    for (const article of [...evaluationArticles, ...fillerArticles(100 - evaluationArticles.length)]) {
      ids[article.key] = (await db.entry.create({
        data: {
          userId, title: article.title, content: articleHtml(article), url: `https://example.com/${article.key}`, givenUrl: `https://example.com/${article.key}`, urlHash: article.key,
          tags: { connectOrCreate: article.tags.map((label) => ({ where: { userId_slug: { userId, slug: label } }, create: { userId, label, slug: label } })) },
        },
      })).id;
    }
    console.info("| Paragraphs retrieved (k) | Paragraph recall | Questions with a hit | Article recall |");
    console.info("|---|---|---|---|");
    const misses: string[] = [];
    for (const k of [5, 10, 20, 40]) {
      const report = await measureRecall((question) => retrieveLibraryParagraphs(userId, question.question, { tag: question.tag }, k), ids, k);
      const percent = (value: number) => `${Math.round(value * 100)}%`;
      console.info(`| ${k} | ${percent(report.paragraphRecall)} | ${percent(report.hitRate)} | ${percent(report.articleRecall)} |`);
      if (k === 40) misses.push(...report.misses.map((miss) => `- ${miss.question} (missing ${miss.missing.join(", ")})`));
    }
    if (misses.length) console.info(`\nMissed at k = 40:\n${misses.join("\n")}`);
  } finally {
    await db.$disconnect();
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
