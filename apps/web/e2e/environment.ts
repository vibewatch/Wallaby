import { resolve } from "node:path";

export const e2ePort = Number(process.env.WALLABY_E2E_PORT ?? 3100);
if (!Number.isInteger(e2ePort) || e2ePort < 1024 || e2ePort > 65534) throw new Error("WALLABY_E2E_PORT must be an integer from 1024 to 65534");
export const e2eBaseUrl = `http://127.0.0.1:${e2ePort}`;
/** The web app's directory; the extension suite runs this harness from its own workspace. */
export const webRoot = resolve(import.meta.dirname, "..");
export const e2eRuntimeRoot = resolve(webRoot, ".tmp", `e2e-${e2ePort}`);

/** The port of the SMTP sink the password-reset spec listens on. */
export const e2eMailPort = e2ePort + 1;

export const e2eEnvironment: Record<string, string> = {
  DATABASE_URL: `file:${resolve(e2eRuntimeRoot, "wallaby.db")}`,
  AUTH_SECRET: "wallaby-e2e-auth-secret-with-at-least-32-characters",
  SITE_CREDENTIALS_KEY: Buffer.alloc(32, 1).toString("base64"),
  TWO_FACTOR_KEY: Buffer.alloc(32, 2).toString("base64"),
  AUTH_TRUST_HOST: "true",
  AUTH_URL: e2eBaseUrl,
  WALLABY_MEDIA_DIR: resolve(e2eRuntimeRoot, "media"),
  TWO_FACTOR_SMTP_HOST: "127.0.0.1",
  TWO_FACTOR_SMTP_PORT: String(e2eMailPort),
  TWO_FACTOR_SMTP_SECURITY: "none",
  TWO_FACTOR_EMAIL_FROM: "Wallaby <wallaby@example.test>",
  // The browser suite stays offline: an unreachable test address must not send a lookup to the Internet Archive.
  WALLABY_ARCHIVE_FALLBACK: "false",
  // No AI provider, even when the shell running the suite has provider credentials, so no article
  // text can reach a real model: blank credentials select none.
  WALLABY_AI_PROVIDER: "",
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_AUTH_TOKEN: "",
  OPENAI_API_KEY: "",
  AZURE_OPENAI_ENDPOINT: "",
};
