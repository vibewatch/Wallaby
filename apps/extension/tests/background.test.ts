import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message, Reply } from "../src/messages";

const root = "chrome-extension://wallaby-test/";
const configuration = { baseUrl: "https://reader.example.test", token: "test-only-token" };
const article = { id: "opaque-id", title: "Saved article", tags: ["Ideas"], archived: false, starred: true, extractionFailed: false };
type MessageHandler = (message: Message, sender: chrome.runtime.MessageSender, respond: (reply: Reply) => void) => boolean;
let listener: MessageHandler;
let contextClick: (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => void;
let installed: () => void;
let started: () => void;
type TestAlarm = { name: string; scheduledTime: number; periodInMinutes?: number };
let alarmFired: (alarm: TestAlarm) => void;
let alarms: Map<string, TestAlarm>;
let store: Record<string, unknown>;
let granted: boolean;

const mock = {
  runtime: {
    id: "wallaby-test",
    getURL: (file: string) => `${root}${file}`,
    getPlatformInfo: vi.fn().mockResolvedValue({}),
    onMessage: { addListener: vi.fn((handler: MessageHandler) => { listener = handler; }) },
    onInstalled: { addListener: vi.fn((handler: () => void) => { installed = handler; }) },
    onStartup: { addListener: vi.fn((handler: () => void) => { started = handler; }) },
  },
  storage: { local: {
    get: vi.fn(async (key: string) => ({ [key]: store[key] })),
    set: vi.fn(async (values: Record<string, unknown>) => { Object.assign(store, values); }),
    remove: vi.fn(async (keys: string | string[]) => { for (const key of [keys].flat()) delete store[key]; }),
    setAccessLevel: vi.fn().mockResolvedValue(undefined),
  } },
  permissions: {
    contains: vi.fn(async () => granted),
    remove: vi.fn(async () => { granted = false; return true; }),
  },
  tabs: { create: vi.fn().mockResolvedValue({}) },
  action: {
    setBadgeText: vi.fn().mockResolvedValue(undefined),
    setBadgeBackgroundColor: vi.fn().mockResolvedValue(undefined),
    setTitle: vi.fn().mockResolvedValue(undefined),
  },
  contextMenus: {
    removeAll: vi.fn().mockResolvedValue(undefined),
    create: vi.fn(),
    onClicked: { addListener: vi.fn((handler: typeof contextClick) => { contextClick = handler; }) },
  },
  scripting: { executeScript: vi.fn() },
  alarms: {
    get: vi.fn(async (name: string) => alarms.get(name)),
    create: vi.fn(async (name: string, info: chrome.alarms.AlarmCreateInfo) => { alarms.set(name, { name, scheduledTime: Date.now(), periodInMinutes: info.periodInMinutes }); }),
    clear: vi.fn(async (name: string) => alarms.delete(name)),
    onAlarm: { addListener: vi.fn((handler: typeof alarmFired) => { alarmFired = handler; }) },
  },
};

function dispatch(message: Message, sender: chrome.runtime.MessageSender = { id: mock.runtime.id, url: `${root}popup.html` }): Promise<Reply> {
  return new Promise((resolve) => {
    const accepted = listener(message, sender, resolve);
    if (!accepted) resolve({ ok: false, error: "Untrusted message rejected" });
  });
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  store = {};
  alarms = new Map();
  granted = true;
  // A test may leave a one-time answer unused (a script it expects never to run).
  mock.scripting.executeScript.mockReset();
  mock.permissions.remove.mockImplementation(async () => { granted = false; return true; });
  vi.stubGlobal("chrome", mock);
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockImplementation(async () => Response.json(article)));
  await import("../src/background");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("extension background trust and connection lifecycle", () => {
  it("accepts extension options opened in a browser tab", async () => {
    expect(await dispatch({ type: "connection" }, { id: mock.runtime.id, url: `${root}options.html`, tab: { id: 1, index: 0, pinned: false, highlighted: true, windowId: 1, active: true, incognito: false, selected: true, discarded: false, autoDiscardable: true, groupId: -1, frozen: false, lastAccessed: Date.now() } })).toEqual({ ok: true, result: {} });
    expect(mock.storage.local.setAccessLevel).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
  });

  it.each([
    { id: "another-extension", url: `${root}popup.html` },
    { id: mock.runtime.id, url: "https://untrusted.example.test" },
    { id: mock.runtime.id, url: `${root}privacy.html` },
    { id: mock.runtime.id, url: `${root}popup.html.attacker` },
  ])("rejects messages outside the popup and options pages", async (sender) => {
    expect(await dispatch({ type: "disconnect" }, sender)).toMatchObject({ ok: false });
    expect(mock.storage.local.remove).not.toHaveBeenCalled();
  });

  it("verifies before storing credentials and never returns tokens", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [], page: 1, perPage: 1, total: 0 }));
    expect(await dispatch({ type: "connect", ...configuration })).toEqual({ ok: true, result: { baseUrl: configuration.baseUrl } });
    expect(store.connection).toEqual(configuration);
    expect(await dispatch({ type: "connection" })).toEqual({ ok: true, result: { baseUrl: configuration.baseUrl } });
  });

  it("keeps the old connection after rejected credentials", async () => {
    store.connection = configuration;
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await dispatch({ type: "connect", ...configuration, token: "invalid" })).toMatchObject({ ok: false });
    expect(store.connection).toEqual(configuration);
    expect(mock.permissions.remove).not.toHaveBeenCalled();
  });

  it("removes newly granted host access when the first connection fails", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await dispatch({ type: "connect", ...configuration })).toMatchObject({ ok: false });
    expect(store).toEqual({});
    expect(granted).toBe(false);
  });

  it("does not send credentials if site access is absent", async () => {
    granted = false;
    expect(await dispatch({ type: "connect", ...configuration })).toMatchObject({ ok: false });
    store.connection = configuration;
    expect(await dispatch({ type: "lookup", url: "https://news.example.test/story" })).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("removes credentials and host access on disconnect", async () => {
    store.connection = configuration;
    store.lastContextSave = { at: Date.now(), message: "Saved" };
    expect(await dispatch({ type: "disconnect" })).toEqual({ ok: true, result: {} });
    expect(store).toEqual({});
    expect(mock.permissions.remove).toHaveBeenCalledWith({ origins: ["https://reader.example.test/*"] });
    expect(granted).toBe(false);
  });

  it("reports failed permission removal without leaving a token behind", async () => {
    store.connection = configuration;
    mock.permissions.remove.mockRejectedValueOnce(new Error("Browser denied removal"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await dispatch({ type: "disconnect" })).toMatchObject({ ok: true, result: { warning: expect.stringContaining("could not be removed") } });
    expect(store).toEqual({});
  });

  it("reports tag-suggestion failures while preserving a successful lookup", async () => {
    store.connection = configuration;
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [article], page: 1, perPage: 1, total: 1 })).mockResolvedValueOnce(new Response(null, { status: 500 }));
    expect(await dispatch({ type: "lookup", url: "https://news.example.test/story" })).toMatchObject({
      ok: true, result: { entry: { id: article.id }, warning: expect.stringContaining("suggestions"), tags: [] },
    });
  });
});

describe("extension capture and context-menu saving", () => {
  it("captures only after an explicit save and validates navigation", async () => {
    store.connection = configuration;
    mock.scripting.executeScript.mockResolvedValueOnce([]).mockResolvedValueOnce([{ result: { url: "https://other.example.test/story", content: "<p>Wrong article</p>" } }]);
    const result = await dispatch({ type: "save", url: "https://news.example.test/story", changes: { title: "Title", tags: [], archived: false, starred: false }, captureTabId: 42 });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("page changed") });
    expect(mock.scripting.executeScript).toHaveBeenNthCalledWith(1, { target: { tabId: 42 }, files: ["capture.js"] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends a YouTube video's player data and captions read in the reader's tab", async () => {
    store.connection = configuration;
    const captions = { languageCode: "en", body: '{"events":[{"tStartMs":0,"segs":[{"utf8":"</script> tides"}]}]}' };
    mock.scripting.executeScript.mockResolvedValueOnce([{ result: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", player: '{"videoDetails":{"videoId":"dQw4w9WgXcQ"}}', captions } }]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(article, { status: 201 }));
    const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const result = await dispatch({ type: "save", url, changes: { title: "Tides", tags: [], archived: false, starred: false }, videoTabId: 7 });
    expect(result).toMatchObject({ ok: true });
    expect(mock.scripting.executeScript).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 7 }, world: "MAIN", args: ["dQw4w9WgXcQ"] }));
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(body.content).toContain('var ytInitialPlayerResponse = {"videoDetails":{"videoId":"dQw4w9WgXcQ"}};');
    expect(body.content).toContain('id="wallaby-youtube-captions"');
    expect(body.content, "the captions cannot close their script early").not.toContain("</script> tides");
  });

  it("saves a video by its address when the tab moved to another page", async () => {
    store.connection = configuration;
    mock.scripting.executeScript.mockResolvedValueOnce([{ result: { url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", player: '{"videoDetails":{"videoId":"dQw4w9WgXcQ"}}', captions: null } }]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(article, { status: 201 }));
    const result = await dispatch({ type: "save", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", changes: { title: "Tides", tags: [], archived: false, starred: false }, videoTabId: 7 });
    expect(result).toMatchObject({ ok: true });
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).content).toBeUndefined();
  });

  it("leaves out oversized player data and captions read in the page", async () => {
    store.connection = configuration;
    const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const changes = { title: "Tides", tags: [], archived: false, starred: false };
    const player = '{"videoDetails":{"videoId":"dQw4w9WgXcQ"}}';
    mock.scripting.executeScript.mockResolvedValueOnce([{ result: { url, player, captions: { languageCode: "en", body: "x".repeat(4_000_001) } } }]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(article, { status: 201 }));
    await dispatch({ type: "save", url, changes, videoTabId: 7 });
    const content = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).content;
    expect(content).toContain("ytInitialPlayerResponse");
    expect(content).not.toContain("wallaby-youtube-captions");

    mock.scripting.executeScript.mockResolvedValueOnce([{ result: { url, player: `{"padding":"${"x".repeat(1_000_001)}"}`, captions: null } }]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(article, { status: 201 }));
    await dispatch({ type: "save", url, changes, videoTabId: 7 });
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body)).content).toBeUndefined();
  });

  it("saves a video by its address when its tab can't be read", async () => {
    store.connection = configuration;
    mock.scripting.executeScript.mockRejectedValueOnce(new Error("Cannot access contents of the page"));
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(article, { status: 201 }));
    const result = await dispatch({ type: "save", url: "https://youtu.be/dQw4w9WgXcQ", changes: { title: "Tides", tags: [], archived: false, starred: false }, videoTabId: 7 });
    expect(result).toMatchObject({ ok: true });
    expect(mock.scripting.executeScript, "youtu.be is a link, not the video's page").not.toHaveBeenCalled();
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).content).toBeUndefined();
  });

  it("installs page and link context menus", async () => {
    installed();
    await vi.waitFor(() => expect(mock.contextMenus.create).toHaveBeenCalledTimes(2));
    expect(mock.contextMenus.create).toHaveBeenCalledWith(expect.objectContaining({ id: "wallaby-save-link", contexts: ["link"] }));
  });

  it("does not overwrite existing metadata from a context-menu save", async () => {
    store.connection = configuration;
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [article], page: 1, perPage: 1, total: 1 }));
    contextClick({ menuItemId: "wallaby-save-link", linkUrl: "https://news.example.test/story", editable: false });
    await vi.waitFor(() => expect(mock.action.setBadgeText).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    expect(store.lastContextSave).toMatchObject({ message: "Already saved: Saved article" });
  });

  it("persists and displays context-menu authorization errors", async () => {
    store.connection = configuration;
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
    contextClick({ menuItemId: "wallaby-save-page", pageUrl: "https://news.example.test/story", editable: false });
    await vi.waitFor(() => expect(mock.action.setBadgeText).toHaveBeenCalledWith({ text: "!" }));
    expect(store.lastContextSave).toMatchObject({ message: expect.stringContaining("rejected or revoked") });
  });
});

describe("saves that wait for an unreachable instance", () => {
  const changes = { title: "Tides", tags: ["Sea"], archived: false, starred: false };
  const offline = () => vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const saved = (url: string) => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST").some(([, init]) => JSON.parse(String(init?.body)).url === url);

  beforeEach(() => { store.connection = configuration; });

  it("keeps a save the instance could not receive, and reports how many wait", async () => {
    offline();
    expect(await dispatch({ type: "save", url: "https://news.example.test/tides", changes })).toMatchObject({ ok: true, result: { queued: true, pending: 1 } });
    expect(store.pendingSaves).toEqual([{ url: "https://news.example.test/tides", instance: configuration.baseUrl, changes, queuedAt: expect.any(Number), attempts: 0 }]);
    expect(alarms.get("wallaby-retry-saves")).toMatchObject({ periodInMinutes: 15 });
    expect(await dispatch({ type: "connection" })).toMatchObject({ ok: true, result: { pending: 1 } });
  });

  it.each([429, 500, 503])("keeps a save the instance answered with HTTP %s", async (status) => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status }));
    expect(await dispatch({ type: "save", url: "https://news.example.test/tides", changes })).toMatchObject({ ok: true, result: { queued: true } });
  });

  it("does not keep a save the instance refused", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: { code: "invalid_request", message: "no" } }, { status: 400 }));
    expect(await dispatch({ type: "save", url: "https://news.example.test/tides", changes })).toMatchObject({ ok: false });
    expect(store.pendingSaves).toBeUndefined();
  });

  it("sends the waiting saves after the next save goes through, and stops the alarm", async () => {
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/first", changes });
    vi.mocked(fetch).mockClear();
    expect(await dispatch({ type: "save", url: "https://news.example.test/second", changes })).toMatchObject({ ok: true, result: { entry: { id: article.id } } });
    await vi.waitFor(() => expect(store.pendingSaves).toBeUndefined());
    expect(saved("https://news.example.test/first")).toBe(true);
    expect(alarms.size).toBe(0);
  });

  it("retries on the alarm and on browser start, keeping saves while the instance is still down", async () => {
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/tides", changes });
    offline();
    alarmFired({ name: "wallaby-retry-saves", scheduledTime: Date.now() });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(store.pendingSaves).toHaveLength(1);
    started();
    await vi.waitFor(() => expect(store.pendingSaves).toBeUndefined());
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("sends saves an earlier version queued, before saves recorded their instance", async () => {
    store.pendingSaves = [{ url: "https://news.example.test/legacy", changes, queuedAt: Date.now() - 60_000 }];
    started();
    await vi.waitFor(() => expect(store.pendingSaves).toBeUndefined());
    expect(saved("https://news.example.test/legacy")).toBe(true);
  });

  it("drops a waiting save the instance refuses for good, with a note the popup shows", async () => {
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/tides", changes });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: { code: "invalid_request", message: "Bad URL", requestId: "5d0c6f3e-1111-2222-3333-444455556666" } }, { status: 400 }));
    alarmFired({ name: "wallaby-retry-saves", scheduledTime: Date.now() });
    await vi.waitFor(() => expect(store.pendingSaves).toBeUndefined());
    expect(await dispatch({ type: "connection" })).toMatchObject({ ok: true, result: {
      failed: [{ title: "Tides", message: expect.stringContaining("(request 5d0c6f3e-1111-2222-3333-444455556666)") }],
    } });
  });

  it("keeps a waiting save when the token is rejected, so reconnecting sends it", async () => {
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/tides", changes });
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
    alarmFired({ name: "wallaby-retry-saves", scheduledTime: Date.now() });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(store.pendingSaves).toHaveLength(1);
  });

  it("keeps at most 50 saves, replaces a page saved again, and leaves out large captured content", async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    for (let index = 0; index < 52; index++) await dispatch({ type: "save", url: `https://news.example.test/${index}`, changes });
    await dispatch({ type: "save", url: "https://news.example.test/51", changes: { ...changes, title: "Again" } });
    const queue = store.pendingSaves as { url: string; changes: { title: string }; content?: string }[];
    expect(queue).toHaveLength(50);
    expect(queue[0]!.url).toBe("https://news.example.test/2");
    expect(queue.at(-1)).toMatchObject({ url: "https://news.example.test/51", changes: { title: "Again" } });

    mock.scripting.executeScript.mockResolvedValueOnce([]).mockResolvedValueOnce([{ result: { url: "https://news.example.test/big", content: "x".repeat(60_000) } }]);
    await dispatch({ type: "save", url: "https://news.example.test/big", changes, captureTabId: 3 });
    mock.scripting.executeScript.mockResolvedValueOnce([]).mockResolvedValueOnce([{ result: { url: "https://news.example.test/small", content: "<p>Small</p>" } }]);
    await dispatch({ type: "save", url: "https://news.example.test/small", changes, captureTabId: 3 });
    const latest = store.pendingSaves as { url: string; content?: string }[];
    expect(latest.find(({ url }) => url.endsWith("/big"))?.content).toBeUndefined();
    expect(latest.find(({ url }) => url.endsWith("/small"))?.content).toBe("<p>Small</p>");
  });

  it("keeps a context-menu save made while offline", async () => {
    offline();
    contextClick({ menuItemId: "wallaby-save-link", linkUrl: "https://news.example.test/story", editable: false });
    await vi.waitFor(() => expect(mock.action.setBadgeText).toHaveBeenCalled());
    expect(store.pendingSaves).toEqual([{ url: "https://news.example.test/story", instance: configuration.baseUrl, queuedAt: expect.any(Number), attempts: 0 }]);
    expect(store.lastContextSave).toMatchObject({ message: expect.stringContaining("1 page waiting to be saved") });
  });

  it("moves past a save the instance keeps failing, and gives it up after 8 tries with a note", async () => {
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/broken", changes });
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/fine", changes });
    const pass = (status: number) => {
      vi.mocked(fetch).mockImplementation(async (_, init) => JSON.parse(String(init?.body)).url.endsWith("/broken") ? new Response(null, { status }) : Response.json(article, { status: 201 }));
      alarmFired({ name: "wallaby-retry-saves", scheduledTime: Date.now() });
    };
    pass(500);
    await vi.waitFor(() => expect(store.pendingSaves).toEqual([expect.objectContaining({ url: "https://news.example.test/broken", attempts: 1 })]));
    expect(saved("https://news.example.test/fine")).toBe(true);
    for (let attempt = 2; attempt <= 7; attempt++) {
      pass(attempt % 2 ? 503 : 408);
      await vi.waitFor(() => expect(store.pendingSaves).toEqual([expect.objectContaining({ attempts: attempt })]));
    }
    pass(502);
    await vi.waitFor(() => expect(store.pendingSaves).toBeUndefined());
    expect(alarms.size).toBe(0);
    expect(await dispatch({ type: "connection" })).toMatchObject({ ok: true, result: { failed: [{ title: "Tides", message: expect.stringContaining("HTTP 502") }] } });
  });

  it("gives up a save the instance still fails a week after it was made", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      offline();
      await dispatch({ type: "save", url: "https://news.example.test/tides", changes });
      vi.setSystemTime(Date.now() + 7 * 86_400_000);
      vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
      alarmFired({ name: "wallaby-retry-saves", scheduledTime: Date.now() });
      await vi.waitFor(() => expect(store.pendingSaves).toBeUndefined());
      expect(await dispatch({ type: "connection" })).toMatchObject({ ok: true, result: { failed: [{ title: "Tides" }] } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops at the first save that can't reach the instance, without counting it", async () => {
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/first", changes });
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/second", changes });
    vi.mocked(fetch).mockClear().mockRejectedValue(new TypeError("Failed to fetch"));
    alarmFired({ name: "wallaby-retry-saves", scheduledTime: Date.now() });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(store.pendingSaves).toEqual([expect.objectContaining({ attempts: 0 }), expect.objectContaining({ attempts: 0 })]);
  });

  it("drops the waiting saves of another instance when connecting to a new one", async () => {
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/tides", changes });
    // One queued by an earlier version, which didn't record the instance: made for the one connected then.
    store.pendingSaves = [...store.pendingSaves as object[], { url: "https://news.example.test/legacy", queuedAt: Date.now() }];
    const other = { baseUrl: "https://other.example.test", token: "other-token" };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [], page: 1, perPage: 1, total: 0 }));
    expect(await dispatch({ type: "connect", ...other })).toMatchObject({ ok: true });
    expect(store.pendingSaves).toBeUndefined();
    expect(alarms.size).toBe(0);
  });

  it("keeps the waiting saves when reconnecting to the same instance", async () => {
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/tides", changes });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [], page: 1, perPage: 1, total: 0 })).mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await dispatch({ type: "connect", ...configuration, token: "new-token" })).toMatchObject({ ok: true });
    expect(store.pendingSaves).toHaveLength(1);
  });

  it("sends only the waiting saves made for the connected instance", async () => {
    store.pendingSaves = [
      { url: "https://news.example.test/elsewhere", instance: "https://other.example.test", queuedAt: Date.now(), attempts: 0 },
      { url: "https://news.example.test/here", instance: configuration.baseUrl, queuedAt: Date.now(), attempts: 0 },
    ];
    alarms.set("wallaby-retry-saves", { name: "wallaby-retry-saves", scheduledTime: Date.now() });
    alarmFired({ name: "wallaby-retry-saves", scheduledTime: Date.now() });
    await vi.waitFor(() => expect(store.pendingSaves).toBeUndefined());
    expect(saved("https://news.example.test/here")).toBe(true);
    expect(saved("https://news.example.test/elsewhere")).toBe(false);
  });

  it("forgets the waiting saves on disconnect", async () => {
    offline();
    await dispatch({ type: "save", url: "https://news.example.test/tides", changes });
    await dispatch({ type: "disconnect" });
    expect(store.pendingSaves).toBeUndefined();
    expect(alarms.size).toBe(0);
  });
});
