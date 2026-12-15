/** The part of Obsidian's `SecretStorage` (Obsidian 1.11.4 and newer) the plugin uses. */
export interface SecretStore {
  getSecret(id: string): string | null;
  setSecret(id: string, secret: string): void;
}

/**
 * Obsidian's secret storage, when this version of Obsidian has it. The plugin supports versions
 * from before it existed, so it is looked up at run time rather than assumed from the typings.
 */
export function secretStoreOf(app: unknown): SecretStore | null {
  const storage = (app as { secretStorage?: Partial<SecretStore> } | null)?.secretStorage;
  return storage && typeof storage.getSecret === "function" && typeof storage.setSecret === "function" ? (storage as SecretStore) : null;
}

/**
 * The token's ID in secret storage. Secrets belong to the device rather than to a vault, so the
 * vault's name is part of the ID: two vaults may connect to different instances.
 */
export function tokenSecretId(vaultName: string): string {
  // FNV-1a: a short, stable, lowercase alphanumeric suffix whatever the vault is called.
  let hash = 0x811c9dc5;
  for (const char of vaultName) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `wallaby-api-token-${hash.toString(16).padStart(8, "0")}`;
}

/**
 * Where the API token is kept: in Obsidian's secret storage when there is one, otherwise (older
 * Obsidian) in the plugin's `data.json` in the vault.
 */
export class TokenStore {
  constructor(private readonly secrets: SecretStore | null, private readonly id: string) {}

  /** Whether the token stays out of the vault. */
  get secure(): boolean {
    return this.secrets !== null;
  }

  /**
   * The token, given what `data.json` holds. A token in `data.json` was saved by an older version
   * of the plugin, or of Obsidian, so it is the latest: it moves into secret storage, and
   * `moved` says `data.json` should be saved again without it.
   */
  load(savedToken: string | undefined): { token: string; moved: boolean } {
    const saved = savedToken ?? "";
    if (!this.secrets) return { token: saved, moved: false };
    if (!saved) return { token: this.read(), moved: false };
    return { token: saved, moved: this.save(saved) === "" };
  }

  /** Keeps the token, and returns what `data.json` should hold in its place. */
  save(token: string): string {
    if (!this.secrets) return token;
    this.write(token);
    // Only once the secret store has it is the copy in the vault dropped.
    return this.read() === token ? "" : token;
  }

  private read(): string {
    try { return this.secrets?.getSecret(this.id) ?? ""; }
    catch { return ""; }
  }

  private write(token: string) {
    try { this.secrets?.setSecret(this.id, token); }
    catch { /* Left in data.json by the caller. */ }
  }
}
