import { Notice, Plugin, PluginSettingTab, Setting, TFile, normalizePath, requestUrl, type App } from "obsidian";

import { FailureNotices, newRequestId, requestFailure } from "./failures";
import { instanceBase } from "./instance";
import { syncHighlights, type ChangePage, type NoteStore, type SyncState, type WallabyClient } from "./sync";
import { secretStoreOf, tokenSecretId, TokenStore } from "./token-store";

interface Settings {
  /** The instance's address, e.g. `https://read.example.com`. */
  url: string;
  /**
   * An API token from Settings → API access in Wallaby. Kept in Obsidian's secret storage when
   * there is one; `data.json` then holds an empty string.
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

/** The API of the reader's instance; requests go nowhere else. */
function instanceClient(settings: Settings): WallabyClient {
  const address = instanceBase(settings.url);
  if ("problem" in address) throw new Error(`${address.problem[0]!.toUpperCase()}${address.problem.slice(1)}.`);
  const { base } = address;
  // `requestUrl` has no timeout; a request that never answers would hold every later sync.
  // Each request carries a fresh `x-request-id`; a failure names it, so the instance's logs can find it.
  const get = async (path: string) => {
    let timer = 0;
    const requestId = newRequestId();
    const response = await Promise.race([
      requestUrl({ url: `${base}${path}`, headers: { authorization: `Bearer ${settings.token.trim()}`, "x-request-id": requestId }, throw: false }),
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
  };
}

export default class WallabyPlugin extends Plugin {
  data: Data = { settings: { ...defaults }, state: { cursor: null, notes: {} } };
  tokens!: TokenStore;
  private running: Promise<void> | null = null;
  private failures = new FailureNotices();

  async onload() {
    this.tokens = new TokenStore(secretStoreOf(this.app), tokenSecretId(this.app.vault.getName()));
    const saved = (await this.loadData()) as Partial<Data> | null;
    const { token, moved } = this.tokens.load(saved?.settings?.token);
    this.data = {
      settings: { ...defaults, ...saved?.settings, token },
      state: { cursor: saved?.state?.cursor ?? null, notes: { ...saved?.state?.notes } },
    };
    // A token an earlier version left in the vault moves to secret storage.
    if (moved) await this.persist();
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
    this.registerInterval(window.setInterval(() => void this.sync(false), syncEveryMinutes * 60_000));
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
        const result = await syncHighlights(instanceClient(this.data.settings), vaultStore(this.app), this.data.settings.folder, this.data.state);
        this.data.state = result.state;
        await this.persist();
        this.failures.succeeded();
        if (manual || result.written.length) new Notice(result.written.length ? `Wallaby: updated ${result.written.length} ${result.written.length === 1 ? "note" : "notes"}.` : "Wallaby: your notes are up to date.");
      } catch (error) {
        const message = `Wallaby: couldn't sync. ${error instanceof Error ? error.message : String(error)}`;
        // Offline, an automatic sync fails every 30 minutes: the reader hears of it only when it keeps failing.
        if (this.failures.failed(manual)) new Notice(message);
        else console.debug(message);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** Saves settings; another instance or token starts over with a full sync. */
  async saveSettings(changes: Partial<Settings>) {
    const before = this.data.settings;
    this.data.settings = { ...before, ...changes };
    if (changes.url !== undefined && changes.url.trim() !== before.url.trim()) this.data.state = { cursor: null, notes: {} };
    await this.persist();
  }

  /** Writes `data.json`; with secret storage, the token goes there instead of into the vault. */
  async persist() {
    const settings = this.data.settings;
    await this.saveData({ ...this.data, settings: { ...settings, token: this.tokens.save(settings.token) } });
  }
}

class WallabySettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: WallabyPlugin) {
    super(app, plugin);
  }

  display() {
    const { containerEl } = this;
    const settings = this.plugin.data.settings;
    containerEl.empty();
    new Setting(containerEl)
      .setName("Instance address")
      .setDesc("Where you read with Wallaby, such as https://read.example.com.")
      .addText((text) => text.setPlaceholder("https://read.example.com").setValue(settings.url).onChange((url) => this.plugin.saveSettings({ url })));
    const token = new Setting(containerEl)
      .setName("API token")
      .setDesc(this.plugin.tokens.secure
        ? "Create one in Wallaby under Settings → API access. It is kept in Obsidian's secret storage on this device, not in the vault."
        : "Create one in Wallaby under Settings → API access.");
    if (!this.plugin.tokens.secure) {
      token.descEl.createEl("p", {
        cls: "mod-warning",
        text: "This version of Obsidian has no secret storage, so the token is saved in the vault, in .obsidian/plugins/wallaby/data.json. Anyone with a copy of the vault can use it: leave that file out of anything you share or sync, or update Obsidian to 1.11.4 or newer to keep the token out of the vault.",
      });
    }
    token
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(settings.token).onChange((token) => this.plugin.saveSettings({ token }));
      });
    new Setting(containerEl)
      .setName("Folder")
      .setDesc("One note per article with highlights. Wallaby writes only between the %% wallaby:begin %% and %% wallaby:end %% lines; what you write around them stays.")
      .addText((text) => text.setPlaceholder("Wallaby").setValue(settings.folder).onChange((folder) => this.plugin.saveSettings({ folder: folder.trim() || "Wallaby" })));
    new Setting(containerEl)
      .setName("Sync")
      .setDesc(`Highlights sync when Obsidian starts and every ${syncEveryMinutes} minutes. The notes use your template from Settings → Highlights export in Wallaby.`)
      .addButton((button) => button.setButtonText("Sync now").setCta().onClick(() => void this.plugin.sync(true)));
  }
}
