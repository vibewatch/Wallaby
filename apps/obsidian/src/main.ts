import { Notice, Plugin, PluginSettingTab, Setting, TFile, normalizePath, requestUrl, type App } from "obsidian";

import { FailureNotices, newRequestId, requestFailure } from "./failures";
import { instanceBase, keepsToken } from "./instance";
import { forInstance, syncHighlights, type ChangePage, type NoteStore, type SyncState, type WallabyClient } from "./sync";
import { tokenSecretId, TokenStore } from "./token-store";

interface Settings {
  /** The instance's address, e.g. `https://read.example.com`. */
  url: string;
  /**
   * An API token from Settings → API access in Wallaby. Kept in Obsidian's secret storage, never
   * in `data.json`.
   */
  token: string;
  /** The vault folder the notes go in. */
  folder: string;
}

interface Data {
  settings: Settings;
  state: SyncState;
}

const defaults: Settings = { url: "", token: "", folder: "Wallaby" };
const syncEveryMinutes = 30;
const requestTimeoutMs = 60_000;

/** The instance's base address from the settings, or why it can't be used. */
function settingsBase(settings: Settings): string {
  const address = instanceBase(settings.url);
  if ("problem" in address) throw new Error(`${address.problem[0]!.toUpperCase()}${address.problem.slice(1)}.`);
  return address.base;
}

/** The API of the reader's instance; requests go nowhere else. */
function instanceClient(base: string, token: string): WallabyClient {
  // `requestUrl` has no timeout; a request that never answers would hold every later sync.
  // Each request carries a fresh `x-request-id`; a failure names it, so the instance's logs can find it.
  const get = async (path: string) => {
    let timer = 0;
    const requestId = newRequestId();
    const response = await Promise.race([
      requestUrl({ url: `${base}${path}`, headers: { authorization: `Bearer ${token.trim()}`, "x-request-id": requestId }, throw: false }),
      new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error(`Wallaby didn't answer within a minute (request ${requestId})`)), requestTimeoutMs); }),
    ]).finally(() => window.clearTimeout(timer));
    const fail = () => requestFailure(response.status, { json: () => response.json as unknown, header: response.headers["x-request-id"] ?? response.headers["X-Request-Id"] }, requestId);
    return { response, fail };
  };
  return {
    async changes(since) {
      const { response, fail } = await get(`/api/annotations${since ? `?since=${encodeURIComponent(since)}` : ""}`);
      if (response.status !== 200) throw fail();
      return response.json as ChangePage;
    },
    async markdown(entryId) {
      const { response, fail } = await get(`/api/entries/${encodeURIComponent(entryId)}/annotations/export.md`);
      if (response.status === 404) return null;
      if (response.status !== 200) throw fail();
      return response.text;
    },
  };
}

function vaultStore(app: App): NoteStore {
  return {
    async read(path) {
      const file = app.vault.getAbstractFileByPath(normalizePath(path));
      return file instanceof TFile ? app.vault.read(file) : null;
    },
    async write(path, content) {
      const target = normalizePath(path);
      const file = app.vault.getAbstractFileByPath(target);
      if (file instanceof TFile) {
        await app.vault.modify(file, content);
        return;
      }
      const folder = target.split("/").slice(0, -1).join("/");
      if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
      await app.vault.create(target, content);
    },
    async byEntry() {
      const notes = new Map<string, string>();
      for (const file of app.vault.getMarkdownFiles()) {
        const id: unknown = app.metadataCache.getFileCache(file)?.frontmatter?.["wallaby-id"];
        if (typeof id === "string" && id) notes.set(id, file.path);
      }
      return notes;
    },
  };
}

export default class WallabyPlugin extends Plugin {
  data: Data = { settings: { ...defaults }, state: { instance: null, cursor: null, notes: {}, retry: {} } };
  tokens!: TokenStore;
  private running: Promise<void> | null = null;
  private failures = new FailureNotices();

  async onload() {
    this.tokens = new TokenStore(this.app.secretStorage, tokenSecretId(this.app.vault.getName()));
    const saved = (await this.loadData()) as Partial<Data> | null;
    this.data = {
      settings: { ...defaults, ...saved?.settings, token: this.tokens.load() },
      state: { instance: saved?.state?.instance ?? null, cursor: saved?.state?.cursor ?? null, notes: { ...saved?.state?.notes }, retry: { ...saved?.state?.retry } },
    };
    this.addSettingTab(new WallabySettingTab(this.app, this));
    this.addCommand({ id: "sync-highlights", name: "Sync highlights now", callback: () => void this.sync(true) });
    // A note the reader moves or renames keeps being updated where it now is.
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      const notes = this.data.state.notes;
      const entryId = Object.keys(notes).find((id) => notes[id] === oldPath);
      if (entryId && file instanceof TFile) {
        notes[entryId] = file.path;
        void this.persist();
      }
    }));
    this.app.workspace.onLayoutReady(() => void this.sync(false));
    // Offline, the timed sync waits for the next time rather than wake the network to fail.
    this.registerInterval(window.setInterval(() => { if (navigator.onLine) void this.sync(false); }, syncEveryMinutes * 60_000));
  }

  configured() {
    return Boolean(this.data.settings.url.trim() && this.data.settings.token.trim());
  }

  /** Syncs once; a sync asked for while one runs waits for it. `manual` reports the result. */
  async sync(manual: boolean) {
    if (!this.configured()) {
      if (manual) new Notice("Wallaby: add your instance's address and an API token in the plugin's settings.");
      return;
    }
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        const base = settingsBase(this.data.settings);
        // Each note's place is saved as soon as it is written, so a sync cut short doesn't forget it.
        const remember = async (state: SyncState) => {
          this.data.state = state;
          await this.persist();
        };
        const result = await syncHighlights(instanceClient(base, this.data.settings.token), vaultStore(this.app), this.data.settings.folder, forInstance(this.data.state, base), remember);
        await remember(result.state);
        const updated = result.written.length ? `updated ${result.written.length} ${result.written.length === 1 ? "note" : "notes"}` : "";
        if (result.failed.length) {
          // The rest of the notes are written; the articles that failed are tried again at each sync.
          const [first] = result.failed;
          const which = result.failed.length === 1 ? `the note for “${first!.title ?? first!.entryId}”` : `${result.failed.length} notes`;
          const failure = `couldn't update ${which}: ${first!.message.replace(/\.$/, "")}. It will be tried again at the next sync.`;
          if (!this.report(`Wallaby: ${updated ? `${updated}, but ` : ""}${failure}`, manual) && updated) new Notice(`Wallaby: ${updated}.`);
        } else {
          this.failures.succeeded();
          if (manual || updated) new Notice(updated ? `Wallaby: ${updated}.` : "Wallaby: your notes are up to date.");
        }
      } catch (error) {
        this.report(`Wallaby: couldn't sync. ${error instanceof Error ? error.message : String(error)}`, manual);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /**
   * Offline, an automatic sync fails every 30 minutes: the reader hears of it only when it keeps
   * failing. Returns whether a notice was shown.
   */
  private report(message: string, manual: boolean): boolean {
    const shown = this.failures.failed(manual);
    if (shown) new Notice(message);
    else console.debug(message);
    return shown;
  }

  /**
   * Saves settings. A new address on another server clears the token, so a token is
   * never sent to a server it wasn't made for; the sync notices the new instance itself (`forInstance`).
   * Returns whether the token was cleared.
   */
  async saveSettings(changes: Partial<Settings>): Promise<boolean> {
    const before = this.data.settings;
    this.data.settings = { ...before, ...changes };
    const cleared = changes.url !== undefined && Boolean(before.token) && !keepsToken(before.url, changes.url);
    if (cleared) this.data.settings.token = "";
    // Secret storage is written only when the token changes, not with every note a sync records.
    if (this.data.settings.token !== before.token && !this.tokens.save(this.data.settings.token)) {
      new Notice("Wallaby: Obsidian's secret storage refused the token, so it is kept only until Obsidian closes.");
    }
    await this.persist();
    return cleared;
  }

  /** Writes `data.json`, without the token: that stays in secret storage, out of the vault. */
  async persist() {
    await this.saveData({ ...this.data, settings: { ...this.data.settings, token: undefined } });
  }
}

class WallabySettingTab extends PluginSettingTab {
  /** What the token and folder fields hold, saved on leaving the field or, failing that, on closing the settings. */
  private fields: { token?: () => string; folder?: () => string } = {};

  constructor(app: App, private readonly plugin: WallabyPlugin) {
    super(app, plugin);
  }

  /** Closing the settings (Esc, or a tap elsewhere on a phone) may not leave the field first. */
  hide() {
    const settings = this.plugin.data.settings;
    const token = this.fields.token?.();
    const folder = this.fields.folder?.().trim() || "Wallaby";
    if ((token !== undefined && token !== settings.token) || (this.fields.folder && folder !== settings.folder)) {
      void this.plugin.saveSettings({ ...(token !== undefined ? { token } : {}), ...(this.fields.folder ? { folder } : {}) });
    }
    this.fields = {};
  }

  display() {
    const { containerEl } = this;
    const settings = this.plugin.data.settings;
    containerEl.empty();
    new Setting(containerEl)
      .setName("Instance address")
      .setDesc("Where you read with Wallaby, such as https://read.example.com.")
      // Saved when the field is left or Enter is pressed, not on each keystroke: a half-typed
      // address would otherwise be synced with, and the token sent to it.
      .addText((text) => {
        text.setPlaceholder("https://read.example.com").setValue(settings.url);
        text.inputEl.addEventListener("change", () => void this.plugin.saveSettings({ url: text.getValue() }).then((cleared) => {
          if (!cleared) return;
          new Notice("Wallaby: the instance address changed, so enter an API token from that instance.");
          this.display();
        }));
      });
    const token = new Setting(containerEl)
      .setName("API token")
      .setDesc("Create one in Wallaby under Settings → API access. It is kept in Obsidian's secret storage on this device, not in the vault.");
    token
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(settings.token);
        this.fields.token = () => text.getValue();
        // Saved once the field is left, as the folder is: each save writes secret storage and `data.json`.
        text.inputEl.addEventListener("change", () => void this.plugin.saveSettings({ token: text.getValue() }));
      });
    new Setting(containerEl)
      .setName("Folder")
      .setDesc("One note per article with highlights. Wallaby writes only between the %% wallaby:begin %% and %% wallaby:end %% lines; what you write around them stays.")
      .addText((text) => {
        text.setPlaceholder("Wallaby").setValue(settings.folder);
        this.fields.folder = () => text.getValue();
        text.inputEl.addEventListener("change", () => void this.plugin.saveSettings({ folder: text.getValue().trim() || "Wallaby" }));
      });
    new Setting(containerEl)
      .setName("Sync")
      .setDesc(`Highlights sync when Obsidian starts and every ${syncEveryMinutes} minutes. The notes use your template from Settings → Highlights export in Wallaby.`)
      .addButton((button) => button.setButtonText("Sync now").setCta().onClick(() => void this.plugin.sync(true)));
  }
}
