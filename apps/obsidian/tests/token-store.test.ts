import { describe, expect, it } from "vitest";

import { secretStoreOf, tokenSecretId, TokenStore, type SecretStore } from "../src/token-store";

function memorySecrets(): SecretStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getSecret: (id) => values.get(id) ?? null,
    setSecret: (id, secret) => { values.set(id, secret); },
  };
}

describe("where the API token is kept", () => {
  it("uses Obsidian's secret storage only when this Obsidian has it", () => {
    const secrets = memorySecrets();
    expect(secretStoreOf({ secretStorage: secrets })).toBe(secrets);
    expect(secretStoreOf({})).toBeNull();
    expect(secretStoreOf({ secretStorage: {} })).toBeNull();
    expect(secretStoreOf(null)).toBeNull();
  });

  it("names the secret per vault, with the characters secret storage accepts", () => {
    expect(tokenSecretId("Notes")).toMatch(/^wallaby-api-token-[0-9a-f]{8}$/);
    expect(tokenSecretId("Notes")).toBe(tokenSecretId("Notes"));
    expect(tokenSecretId("Notes")).not.toBe(tokenSecretId("Work"));
    expect(tokenSecretId("笔记")).toMatch(/^wallaby-api-token-[0-9a-f]{8}$/);
  });

  it("keeps the token in secret storage and out of data.json", () => {
    const secrets = memorySecrets();
    const store = new TokenStore(secrets, "wallaby-api-token-test");
    expect(store.secure).toBe(true);
    expect(store.save("wby_secret")).toBe("");
    expect(secrets.values.get("wallaby-api-token-test")).toBe("wby_secret");
    expect(store.load("")).toEqual({ token: "wby_secret", moved: false });
  });

  it("moves a token saved in data.json into secret storage", () => {
    const secrets = memorySecrets();
    const store = new TokenStore(secrets, "wallaby-api-token-test");
    expect(store.load("wby_old")).toEqual({ token: "wby_old", moved: true });
    expect(secrets.values.get("wallaby-api-token-test")).toBe("wby_old");
  });

  it("takes a token in data.json as the latest, saved while secret storage was unavailable", () => {
    const secrets = memorySecrets();
    secrets.values.set("wallaby-api-token-test", "wby_older");
    expect(new TokenStore(secrets, "wallaby-api-token-test").load("wby_newer")).toEqual({ token: "wby_newer", moved: true });
    expect(secrets.values.get("wallaby-api-token-test")).toBe("wby_newer");
  });

  it("keeps the token in data.json when secret storage fails or is missing", () => {
    const failing: SecretStore = { getSecret: () => null, setSecret: () => { throw new Error("locked"); } };
    expect(new TokenStore(failing, "wallaby-api-token-test").save("wby_secret")).toBe("wby_secret");
    expect(new TokenStore(failing, "wallaby-api-token-test").load("wby_secret")).toEqual({ token: "wby_secret", moved: false });
    const plain = new TokenStore(null, "wallaby-api-token-test");
    expect(plain.secure).toBe(false);
    expect(plain.save("wby_secret")).toBe("wby_secret");
    expect(plain.load("wby_secret")).toEqual({ token: "wby_secret", moved: false });
  });
});
