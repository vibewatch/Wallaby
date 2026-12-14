import { expect, test, type Page } from "@playwright/test";

import { preservingPreferences, signIn } from "./helpers";

/**
 * Listening with the browser's voice, stood in for by a fake `speechSynthesis` that records what
 * it is asked to say. With `autoEnd`, each utterance "finishes" a moment after it starts, so whole
 * articles play through quickly.
 */
async function fakeSpeech(page: Page, { autoEnd }: { autoEnd: boolean }) {
  await page.addInitScript((finish: boolean) => {
    const state = window as unknown as { spoken: string[]; cancels: number; mediaActions: string[] };
    state.spoken = [];
    state.cancels = 0;
    state.mediaActions = [];
    let current: SpeechSynthesisUtterance | null = null;
    const fake = {
      speak(utterance: SpeechSynthesisUtterance) {
        state.spoken.push(utterance.text);
        current = utterance;
        if (finish) setTimeout(() => { if (current === utterance) utterance.onend?.(new Event("end") as SpeechSynthesisEvent); }, 30);
      },
      cancel() { state.cancels += 1; current = null; },
      getVoices: () => [],
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(window, "speechSynthesis", { value: fake, configurable: true });
    // Record which lock-screen actions the page handles.
    const session = navigator.mediaSession;
    if (session) {
      const original = session.setActionHandler.bind(session);
      session.setActionHandler = (action, handler) => {
        if (handler) state.mediaActions.push(action);
        else state.mediaActions = state.mediaActions.filter((name) => name !== action);
        original(action, handler);
      };
    }
  }, autoEnd);
}

async function saveArticle(page: Page, title: string, paragraphs: string[]) {
  const response = await page.request.post("/api/entries", {
    data: { url: `https://example.com/${encodeURIComponent(title)}-${Date.now()}`, title, content: `<article>${paragraphs.map((text) => `<p>${text}</p>`).join("")}</article>` },
  });
  expect(response.ok()).toBe(true);
  return (await response.json() as { id: string }).id;
}

const spoken = (page: Page) => page.evaluate(() => (window as unknown as { spoken: string[] }).spoken);

test("articles added to the queue play one after another", async ({ page }) => {
  await fakeSpeech(page, { autoEnd: true });
  await signIn(page);
  await page.request.delete("/api/listen-queue");
  const unique = Date.now();
  const first = `Queued tides ${unique}`;
  const second = `Queued moons ${unique}`;
  await saveArticle(page, first, [`The tide comes in ${unique}.`, `The tide goes out ${unique}.`]);
  await saveArticle(page, second, [`The moon rises ${unique}.`, `The moon sets ${unique}.`]);

  await page.goto("/entries?view=unread");
  await page.getByRole("button", { name: `Add to queue: ${first}` }).click();
  await expect(page.getByText("Added to your listen queue.")).toBeVisible();
  await page.getByRole("button", { name: `Add to queue: ${second}` }).click();
  await expect(page.getByText("Added to your listen queue.")).toBeVisible();

  await page.goto("/entries/queue");
  const queue = page.getByRole("list", { name: "Listen queue" });
  await expect(queue.getByRole("listitem")).toHaveCount(2);
  await expect(queue.getByRole("listitem").first()).toContainText(first);
  await page.getByRole("button", { name: "Start" }).click();

  // The first article plays to its end, then the second follows without a click.
  await expect.poll(() => spoken(page), { timeout: 20_000 }).toContain(`The moon sets ${unique}.`);
  const said = await spoken(page);
  expect(said.indexOf(`The tide comes in ${unique}.`)).toBeLessThan(said.indexOf(`The tide goes out ${unique}.`));
  expect(said.indexOf(`The tide goes out ${unique}.`)).toBeLessThan(said.indexOf(`The moon rises ${unique}.`));
  await expect(page.getByText("That was the end of your queue.")).toBeVisible();
  // Finished items leave the queue.
  await expect(queue).toHaveCount(0);
  await expect(page.getByText("Nothing queued yet.")).toBeVisible();
  await page.getByRole("button", { name: "Stop listening" }).click();
});

test("listening resumes from the paragraph it reached", async ({ page }) => {
  await fakeSpeech(page, { autoEnd: false });
  await signIn(page);
  const unique = Date.now();
  const id = await saveArticle(page, `Resume ${unique}`, ["First paragraph.", "Second paragraph.", "Third paragraph."]);

  await page.goto(`/entries/${id}`);
  await page.getByRole("button", { name: "Listen", exact: true }).click();
  await expect(page.locator(".article-content .is-reading")).toHaveText("First paragraph.");
  await page.getByRole("button", { name: "Next paragraph" }).click();
  await expect(page.locator(".article-content .is-reading")).toHaveText("Second paragraph.");
  // Pausing reports the position at once.
  const reported = page.waitForResponse((response) => response.url().endsWith(`/api/entries/${id}/progress`) && response.request().postData()?.includes('"paragraph":1') === true);
  await page.getByRole("button", { name: "Pause" }).click();
  expect((await reported).ok()).toBe(true);

  await page.reload();
  await expect(page.getByRole("button", { name: "Start from the beginning" })).toBeVisible();
  await page.getByRole("button", { name: "Continue from paragraph 2" }).click();
  await expect(page.locator(".article-content .is-reading")).toHaveText("Second paragraph.");
  expect(await (await page.request.get(`/api/entries/${id}`)).json()).toMatchObject({ listenParagraph: 1, listenedAt: expect.any(String) });
  await page.getByRole("button", { name: "Stop listening" }).click();
});

test("narration keeps playing between the library and the article, with lock-screen controls", async ({ page }) => {
  await fakeSpeech(page, { autoEnd: false });
  await signIn(page);
  const unique = Date.now();
  const title = `Carry on ${unique}`;
  const id = await saveArticle(page, title, ["One long paragraph to keep reading.", "Another one."]);

  await page.goto(`/entries/${id}`);
  await page.evaluate(() => { (window as unknown as { sameDocument: boolean }).sameDocument = true; });
  await page.getByRole("button", { name: "Listen", exact: true }).click();
  const bar = page.getByRole("region", { name: "Read aloud" });
  await expect(bar.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { mediaActions: string[] }).mediaActions).then((actions) => [...new Set(actions)].sort()))
    .toEqual(expect.arrayContaining(["nexttrack", "pause", "play", "previoustrack"]));
  const cancelsBefore = await page.evaluate(() => (window as unknown as { cancels: number }).cancels);

  await page.getByRole("link", { name: "Library", exact: true }).first().click();
  await expect(page).toHaveURL(/\/entries(\?|$)/);
  // The same page, still speaking, now as a mini player with the article's title.
  expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true);
  await expect(bar.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(bar.getByRole("link", { name: title })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { cancels: number }).cancels)).toBe(cancelsBefore);
  expect(await page.evaluate(() => navigator.mediaSession.metadata?.title)).toBe(title);

  // The lock screen's "next" moves to the next paragraph.
  await page.evaluate(() => (window as unknown as { spoken: string[] }).spoken.splice(0));
  await bar.getByRole("button", { name: "Next paragraph" }).click();
  await expect.poll(() => spoken(page)).toContain("Another one.");

  await bar.getByRole("link", { name: title }).click();
  await expect(page).toHaveURL(new RegExp(`/entries/${id}`));
  await expect(page.locator(".article-content .is-reading")).toHaveText("Another one.");
  await expect(page.getByRole("button", { name: "Listening", exact: true })).toBeVisible();
  await bar.getByRole("button", { name: "Stop listening" }).click();
  await expect(bar).toHaveCount(0);
});

test("the daily briefing is set up in settings", async ({ page }) => {
  await preservingPreferences(async () => {
    await signIn(page);
    await page.goto("/entries/settings");
    const section = page.locator("#listening");
    await section.getByLabel("Make a daily briefing").check();
    await section.getByLabel("Briefing time", { exact: true }).fill("06:30");
    await section.getByLabel("Briefing time zone").selectOption("Asia/Shanghai");
    await section.getByLabel("Briefing articles").selectOption("unread");
    await section.getByLabel("Briefing article limit").selectOption("5");
    await section.getByLabel("Briefing length").selectOption("15");
    await section.getByLabel("Archive articles when I finish listening to them").check();
    await section.getByRole("button", { name: "Save listening settings" }).click();
    await expect(page.getByText("Listening settings saved.")).toBeVisible();

    expect(await (await page.request.get("/api/preferences")).json()).toMatchObject({
      autoArchiveListened: true,
      briefing: { enabled: true, time: "06:30", timezone: "Asia/Shanghai", source: { kind: "unread", limit: 5 }, length: 15 },
    });
    await page.reload();
    await expect(section.getByLabel("Make a daily briefing")).toBeChecked();
    await expect(section.getByLabel("Briefing time", { exact: true })).toHaveValue("06:30");
    await expect(section.getByLabel("Briefing length")).toHaveValue("15");
  });
});
