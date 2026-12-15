import type { SecretStorage } from "obsidian";

/** The part of Obsidian's secret storage the plugin uses. */
export type SecretStore = Pick<SecretStorage, "getSecret" | "setSecret">;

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

/** The API token, kept in Obsidian's secret storage on this device and never in the vault. */
export class TokenStore {
  constructor(private readonly secrets: SecretStore, private readonly id: string) {}

  load(): string {
    try { return this.secrets.getSecret(this.id) ?? ""; }
    catch { return ""; }
  }

  /** Keeps the token; returns whether secret storage took it (a locked keyring can refuse it). */
  save(token: string): boolean {
    try { this.secrets.setSecret(this.id, token); }
    catch { return false; }
    return this.load() === token;
  }
}
