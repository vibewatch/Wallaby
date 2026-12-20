import { articleUrl, connectionInput, hostPermission, readerUrl, WallabyClient, type Connection } from "./api";
import { clearPendingSaves, enqueueSave, failedSaves, forgetOtherInstances, pendingSaves, retryPendingSaves, RETRY_ALARM, shouldQueue } from "./pending";
import { captureVideo, checkedVideo, videoPage, youtubeVideoId } from "./youtube";
import { api } from "./browser";
import type { Message, Reply, Result } from "./messages";

declare const WallabyCapture: { capture: () => { url: string; content: string } };

const CONFIG_KEY = "connection";
const STATUS_KEY = "lastContextSave";
let connectionGeneration = 0;
let stateTail: Promise<unknown> = Promise.resolve();

function changeState<T>(operation: () => Promise<T>): Promise<T> {
  const run = stateTail.then(operation, operation);
  stateTail = run.catch(() => undefined);
  return run;
}

function checkConnection(generation: number) {
  if (generation !== connectionGeneration) throw new Error("The connection changed. Reconnect before saving.");
}

async function revokeHost(baseUrl: string): Promise<boolean> {
  const permission = { origins: [hostPermission(baseUrl)] };
  try {
    await api.permissions.remove(permission);
    return !await api.permissions.contains(permission);
  } catch {
    console.warn("Wallaby could not remove an instance's site permission. Remove it in browser extension settings.");
    return false;
  }
}

async function connection(): Promise<Connection> {
  const stored = (await api.storage.local.get(CONFIG_KEY))[CONFIG_KEY];
  if (!stored) throw new Error("Connect your Wallaby instance in extension settings first.");
  const config = connectionInput(stored);
  if (!await api.permissions.contains({ origins: [hostPermission(config.baseUrl)] })) {
    throw new Error("Site access was removed. Reconnect your instance in extension settings.");
  }
  return config;
}

async function handle(message: Message): Promise<Result> {
  const generation = message.type === "connect" || message.type === "disconnect" ? ++connectionGeneration : connectionGeneration;
  if (message.type === "connection") {
    const stored = (await api.storage.local.get(CONFIG_KEY))[CONFIG_KEY];
    const status = (await api.storage.local.get(STATUS_KEY))[STATUS_KEY];
    return {
      ...(stored ? { baseUrl: instanceAddress(stored) } : {}),
      ...(status && typeof status === "object" && "at" in status && typeof status.at === "number" &&
        "message" in status && typeof status.message === "string" && Date.now() - status.at < 300_000 ? { notice: status.message } : {}),
      ...await queueStatus(),
    };
  }
  if (message.type === "disconnect") {
    return changeState(async () => {
      checkConnection(generation);
      const stored = (await api.storage.local.get(CONFIG_KEY))[CONFIG_KEY];
      await api.storage.local.remove([CONFIG_KEY, STATUS_KEY]);
      await clearPendingSaves();
      const revoked = !stored || await revokeHost(instanceAddress(stored));
      await api.action.setBadgeText({ text: "" });
      return revoked ? {} : { warning: "Site access could not be removed. Remove it in your browser's extension settings." };
    });
  }
  if (message.type === "connect") {
    const config = connectionInput(message);
    if (!await api.permissions.contains({ origins: [hostPermission(config.baseUrl)] })) throw new Error("Allow access to your instance before connecting.");
    const previous = (await api.storage.local.get(CONFIG_KEY))[CONFIG_KEY];
    checkConnection(generation);
    try { await new WallabyClient(config).verify(); }
    catch (error) {
      return changeState(async () => {
        checkConnection(generation);
        const revoked = previous && hostPermission(instanceAddress(previous)) === hostPermission(config.baseUrl) ||
          await revokeHost(config.baseUrl);
        throw new Error(`${errorMessage(error)}${revoked ? "" : " Site access could not be removed. Remove it in browser extension settings."}`);
      });
    }
    return changeState(async () => {
      checkConnection(generation);
      await api.storage.local.set({ [CONFIG_KEY]: config });
      await api.storage.local.remove(STATUS_KEY);
      // Saves queued for another instance would otherwise go to this one.
      await forgetOtherInstances(config.baseUrl);
      const revoked = !previous || hostPermission(instanceAddress(previous)) === hostPermission(config.baseUrl) ||
        await revokeHost(instanceAddress(previous));
      return { baseUrl: config.baseUrl, ...(!revoked ? { warning: "The old instance still has site access. Remove it in your browser's extension settings." } : {}) };
    });
  }
  const config = await connection();
  checkConnection(generation);
  const client = new WallabyClient(config);
  if (message.type === "lookup") {
    // Both at once, so the popup fills (and the network goes quiet) after one round trip.
    const [found, tags] = await Promise.allSettled([client.find(message.url), client.tags()]);
    if (found.status === "rejected") throw found.reason;
    if (tags.status === "fulfilled") return { entry: found.value, tags: tags.value };
    return { entry: found.value, tags: [], warning: "Tag suggestions could not load. You can still enter tags manually." };
  }
  if (message.type === "save") {
    let content: string | undefined;
    if (message.captureTabId !== undefined) {
      await api.scripting.executeScript({ target: { tabId: message.captureTabId }, files: ["capture.js"] });
      const [captured] = await api.scripting.executeScript({
        target: { tabId: message.captureTabId },
        func: () => WallabyCapture.capture(),
      });
      if (!captured?.result || articleUrl(captured.result.url) !== articleUrl(message.url)) {
        throw new Error("The page changed while saving. Reopen the extension on the article.");
      }
      content = captured.result.content;
    }
    const videoId = message.videoTabId !== undefined && content === undefined ? youtubeVideoId(message.url) : null;
    if (videoId) content = await videoContent(message.videoTabId!, videoId, message.url);
    checkConnection(generation);
    let entry;
    try { entry = await client.save(message.url, message.changes, content); }
    catch (error) {
      checkConnection(generation);
      if (!shouldQueue(error)) throw error;
      // The instance is unreachable or briefly down: the save waits and is retried.
      const pending = await enqueueSave({ url: message.url, instance: config.baseUrl, changes: message.changes, ...(content === undefined ? {} : { content }) }, Date.now(), () => generation === connectionGeneration);
      return { queued: true, pending };
    }
    checkConnection(generation);
    retrySoon(client, generation);
    return { entry };
  }
  if (message.type === "update") return { entry: await client.update(message.id, message.changes) };
  if (message.type === "delete") { await client.remove(message.id); return {}; }
  if (message.type === "open") {
    await api.tabs.create({ url: message.id ? readerUrl(config.baseUrl, message.id) : `${config.baseUrl}/entries` });
    return {};
  }
  throw new Error("Unknown extension action. Reload the extension and try again.");
}

/**
 * A YouTube video's player data and captions, read in the reader's tab; nothing when they can't be,
 * or when the tab no longer shows the page asked for (the reader moved on while saving): the
 * instance then reads the video itself, so the save still matches its address.
 */
async function videoContent(tabId: number, id: string, url: string): Promise<string | undefined> {
  try {
    const [captured] = await api.scripting.executeScript({ target: { tabId }, world: "MAIN", func: captureVideo, args: [id] });
    const video = checkedVideo(captured?.result);
    return video && articleUrl(video.url) === articleUrl(url) ? videoPage(video) : undefined;
  } catch {
    // The instance reads the video itself, and says so when YouTube hides the transcript from it.
    return undefined;
  }
}

async function queueStatus(): Promise<Pick<Result, "pending" | "failed">> {
  const pending = (await pendingSaves()).length;
  const failed = (await failedSaves()).map(({ title, message }) => ({ title, message }));
  return { ...(pending ? { pending } : {}), ...(failed.length ? { failed } : {}) };
}

/** Sends the waiting saves when the instance is connected; failures are kept for the next try. */
async function retryPending(client?: WallabyClient, generation = connectionGeneration): Promise<void> {
  if (!(await pendingSaves()).length) return;
  let active = client;
  if (!active) {
    try { active = new WallabyClient(await connection()); }
    catch { return; }
  }
  await retryPendingSaves(active, () => Date.now(), () => generation === connectionGeneration);
}

/** After a save goes through, the instance is back: the waiting saves follow it. */
function retrySoon(client?: WallabyClient, generation = connectionGeneration) {
  void keepWorkerAlive(() => retryPending(client, generation)).catch(() => console.warn("Wallaby could not retry the saves waiting for your instance."));
}

function instanceAddress(value: unknown): string {
  if (!value || typeof value !== "object" || !("baseUrl" in value) || typeof value.baseUrl !== "string") {
    throw new Error("The stored connection is invalid. Reconnect in extension settings.");
  }
  return value.baseUrl;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The extension could not complete this action. Please retry.";
}

function waitingLabel(count: number): string {
  return `${count} ${count === 1 ? "page" : "pages"} waiting to be saved`;
}

async function keepWorkerAlive<T>(operation: () => Promise<T>): Promise<T> {
  // A publisher fetch can exceed a Chrome worker's idle period.
  const interval = setInterval(() => {
    void api.runtime.getPlatformInfo().catch(() => console.warn("Wallaby could not keep its worker active. Reopen the popup to check whether the save completed."));
  }, 20_000);
  try { return await operation(); }
  finally { clearInterval(interval); }
}

api.runtime.onMessage.addListener((message: Message, sender, respond: (reply: Reply) => void) => {
  if (sender.id !== api.runtime.id ||
    !["popup.html", "options.html"].some((page) => sender.url === api.runtime.getURL(page))) return false;
  void keepWorkerAlive(() => handle(message))
    .then((result) => respond({ ok: true, result }))
    .catch((error: unknown) => respond({ ok: false, error: errorMessage(error) }));
  return true;
});

async function createMenus() {
  await api.contextMenus.removeAll();
  api.contextMenus.create({ id: "wallaby-save-page", title: "Save page to Wallaby", contexts: ["page"], documentUrlPatterns: ["http://*/*", "https://*/*"] });
  api.contextMenus.create({ id: "wallaby-save-link", title: "Save link to Wallaby", contexts: ["link"], targetUrlPatterns: ["http://*/*", "https://*/*"] });
}

api.runtime.onInstalled.addListener(() => { void createMenus().catch(() => console.error("Wallaby could not install its context menus.")); });
api.runtime.onStartup.addListener(() => {
  void createMenus().catch(() => console.error("Wallaby could not restore its context menus."));
  retrySoon();
});
api.alarms.onAlarm.addListener((alarm) => { if (alarm.name === RETRY_ALARM) retrySoon(); });
api.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "wallaby-save-page" && info.menuItemId !== "wallaby-save-link") return;
  const url = info.menuItemId === "wallaby-save-link" ? info.linkUrl : info.pageUrl;
  if (!url) return;
  const generation = connectionGeneration;
  void keepWorkerAlive(async () => {
    let notice: string;
    let badge: string;
    try {
      const client = new WallabyClient(await connection());
      try {
        const existing = await client.find(url);
        const entry = existing ?? await client.save(url);
        notice = `${existing ? "Already saved" : "Saved"}: ${entry.title}${entry.incomplete ? ". Extraction was incomplete; open the reader to retry." : ""}`;
        badge = entry.incomplete ? "!" : "✓";
        checkConnection(generation);
        retrySoon(client, generation);
      } catch (error) {
        if (!shouldQueue(error)) throw error;
        checkConnection(generation);
        const pending = await enqueueSave({ url: articleUrl(url), instance: client.baseUrl }, Date.now(), () => generation === connectionGeneration);
        notice = `Your instance could not be reached; the page will be saved when it is back (${waitingLabel(pending)}).`;
        badge = "…";
      }
    } catch (error) {
      notice = errorMessage(error);
      badge = "!";
    }
    await changeState(async () => {
      if (generation !== connectionGeneration) return;
      await api.storage.local.set({ [STATUS_KEY]: { at: Date.now(), message: notice } });
      await api.action.setBadgeBackgroundColor({ color: badge === "!" ? "#9f3d36" : "#b74e32" });
      await api.action.setBadgeText({ text: badge, ...(tab?.id === undefined ? {} : { tabId: tab.id }) });
      await api.action.setTitle({ title: `Wallaby — ${notice}`, ...(tab?.id === undefined ? {} : { tabId: tab.id }) });
    });
  }).catch(() => console.error("Wallaby could not display the context-menu save result. Open the popup to check your library."));
});

if (api.storage.local.setAccessLevel) {
  void api.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
    .catch(() => console.error("Wallaby could not restrict local storage access."));
}
