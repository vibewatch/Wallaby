import { describe, expect, it } from "vitest";

import { tokenSecretId, TokenStore, type SecretStore } from "../src/token-store";

function memorySecrets(): SecretStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getSecret: (id) => values.get(id) ?? null,
    setSecret: (id, secret) => { values.set(id, secret); },
  };
}

describe("where the API token is kept", () => {
  it("names the secret per vault, with the characters secret storage accepts", () => {
    expect(tokenSecretId("Notes")).toMatch(/^wallaby-api-token-[0-9a-f]{8}$/);
    expect(tokenSecretId("Notes")).toBe(tokenSecretId("Notes"));
    expect(tokenSecretId("Notes")).not.toBe(tokenSecretId("Work"));
    expect(tokenSecretId("笔记")).toMatch(/^wallaby-api-token-[0-9a-f]{8}$/);
  });

  it("keeps the token in secret storage", () => {
    const secrets = memorySecrets();
    const store = new TokenStore(secrets, "wallaby-api-token-test");
    expect(store.load()).toBe("");
    expect(store.save("wby_secret")).toBe(true);
    expect(secrets.values.get("wallaby-api-token-test")).toBe("wby_secret");
    expect(new TokenStore(secrets, "wallaby-api-token-test").load()).toBe("wby_secret");
  });

  it("says when secret storage refuses the token", () => {
    const failing: SecretStore = { getSecret: () => { throw new Error("locked"); }, setSecret: () => { throw new Error("locked"); } };
    expect(new TokenStore(failing, "wallaby-api-token-test").save("wby_secret")).toBe(false);
    expect(new TokenStore(failing, "wallaby-api-token-test").load()).toBe("");
  });
});
