/**
 * Seeds a throwaway database for the mobile apps' end-to-end tests: one reader on Plus (so the
 * natural voice is included), an API token, a few short English articles with stored content, so
 * nothing is fetched from the network, and today's briefing, skipped since Studio isn't set up.
 *
 *   DATABASE_URL=file:/tmp/mobile-e2e.db WALLABY_SEED_TOKEN=wb_… npx tsx scripts/seed-mobile-e2e.ts
 *
 * Set WALLABY_SEED_PASSWORD too to give the reader a password, for signing in from the apps.
 *
 * Run `prisma migrate deploy` on the database first. Never point it at a real instance.
 */
import { createHash, randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

const token = process.env.WALLABY_SEED_TOKEN;
if (!token || token.length < 20) throw new Error("Set WALLABY_SEED_TOKEN to the API token the tests will use (at least 20 characters)");
const password = process.env.WALLABY_SEED_PASSWORD;
if (!process.env.DATABASE_URL?.startsWith("file:")) throw new Error("The mobile seed only writes to a local SQLite database");

const articles = [
  {
    title: "How tides work",
    domain: "tides.example",
    paragraphs: [
      "The moon pulls on the oceans, and the water bulges toward it.",
      "On the far side of the planet a second bulge forms, so most coasts see two high tides a day.",
      "When the sun and the moon line up, their pull adds together and the tides are larger.",
      "These are called spring tides, although they have nothing to do with the season.",
      "When the sun and the moon pull at right angles, the tides are smaller, and we call them neap tides.",
      "The shape of a coastline matters too. A narrow bay can funnel the rising water until the tide is many metres high.",
      "In the Bay of Fundy the difference between low and high water can be greater than the height of a three storey house.",
      "Some seas barely have tides at all. The Mediterranean is almost closed, so the water has little room to rise and fall.",
      "Tides also slow the Earth down. Every century the day grows a tiny fraction of a second longer.",
      "The same pull is slowly pushing the moon away from us, by a few centimetres every year.",
      "Long ago, sailors timed their departures by the tides, leaving harbour as the water began to fall.",
      "Today tide tables are worked out years in advance, because the motions of the moon and the sun are so regular.",
    ],
  },
  {
    title: "Why bees dance",
    domain: "bees.example",
    paragraphs: [
      "A honeybee that finds flowers returns to the hive and dances on the comb.",
      "The angle of the dance tells the others which way to fly, measured from the sun.",
      "The length of the waggle tells them how far away the flowers are.",
    ],
  },
  {
    title: "A short history of bread",
    domain: "bread.example",
    paragraphs: [
      "People were baking flat breads long before they learned to farm grain.",
      "Leavened bread came later, when wild yeast was allowed to ferment the dough.",
      "Sourdough bakers still keep a starter alive with flour and water every day.",
    ],
  },
];

const db = new PrismaClient();
try {
  const user = await db.user.create({
    data: { username: "mobile-reader", name: "Mobile Reader", email: "mobile@example.test", passwordHash: password ? await hash(password, 10) : null, preference: { create: {} } },
  });
  await db.subscription.create({ data: { userId: user.id, plan: "plus", status: "active", source: "admin" } });
  await db.apiToken.create({ data: { userId: user.id, name: "Mobile end-to-end tests", tokenHash: createHash("sha256").update(token).digest("hex") } });
  for (const [index, article] of articles.entries()) {
    const url = `https://${article.domain}/${index + 1}`;
    await db.entry.create({
      data: {
        userId: user.id,
        url,
        givenUrl: url,
        urlHash: createHash("sha256").update(`${url}#${randomUUID()}`).digest("hex"),
        title: article.title,
        domainName: article.domain,
        language: "en",
        readingTime: 1,
        content: article.paragraphs.map((text) => `<p>${text}</p>`).join("\n"),
        // Newest first in the library: the first article is the newest.
        createdAt: new Date(Date.now() - index * 60_000),
      },
    });
  }
  // An archived article with a month-old highlight, due in today's review. Only the review shows
  // it, so its title never matches the library's rows.
  const quote = "The moon drifts about four centimetres further from the Earth every year.";
  const archived = await db.entry.create({
    data: {
      userId: user.id,
      url: "https://moon.example/drift",
      givenUrl: "https://moon.example/drift",
      urlHash: createHash("sha256").update(`https://moon.example/drift#${randomUUID()}`).digest("hex"),
      title: "Notes on the drifting moon",
      domainName: "moon.example",
      language: "en",
      readingTime: 1,
      archived: true,
      archivedAt: new Date(Date.now() - 20 * 86_400_000),
      content: `<p>Lasers bounced off mirrors left on the moon measure its distance.</p>\n<p>${quote}</p>`,
      createdAt: new Date(Date.now() - 40 * 86_400_000),
    },
  });
  await db.annotation.create({
    data: { userId: user.id, entryId: archived.id, quote, text: "", ranges: [], anchors: [{ paragraph: 1, start: 0, end: quote.length }], createdAt: new Date(Date.now() - 30 * 86_400_000) },
  });
  // Today's briefing (by UTC, as the test devices run), skipped as on an instance without Studio: the
  // phones' background check announces it.
  await db.briefing.create({ data: { userId: user.id, date: new Date().toISOString().slice(0, 10), status: "skipped", reason: "unavailable", minutes: 5, entries: [] } });
  console.info(`Seeded ${articles.length} articles for ${user.username}`);
} finally {
  await db.$disconnect();
}
