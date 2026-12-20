import { selectedTextProvider, textProviderIds } from "./ai/provider-selection";

type Environment = Record<string, string | undefined>;

export class ProductionConfigurationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid production configuration:\n- ${issues.join("\n- ")}`);
    this.name = "ProductionConfigurationError";
    this.issues = issues;
  }
}

export function validateProductionEnvironment(env: Environment = process.env): { warnings: string[] } {
  const issues: string[] = [];
  const warnings: string[] = [];
  const authSecret = value(env, "AUTH_SECRET");
  if (!authSecret || authSecret.length < 32 || looksLikePlaceholder(authSecret)) {
    issues.push("AUTH_SECRET must be a non-placeholder secret containing at least 32 characters");
  }

  const databaseUrl = value(env, "DATABASE_URL");
  if (!databaseUrl) issues.push("DATABASE_URL is required");
  else if (/^postgres(?:ql)?:/.test(databaseUrl)) {
    try {
      const url = new URL(databaseUrl);
      if (!url.hostname || !url.username || !url.password || url.pathname.length < 2) throw new Error();
    } catch {
      issues.push("DATABASE_URL must be a valid PostgreSQL URL with host, database, username and password");
    }
    if (env.DATABASE_PROVIDER && env.DATABASE_PROVIDER !== "postgresql") issues.push("DATABASE_URL does not match this image's DATABASE_PROVIDER");
  } else if (databaseUrl.startsWith("file:")) {
    if (env.DATABASE_PROVIDER && env.DATABASE_PROVIDER !== "sqlite") issues.push("DATABASE_URL does not match this image's DATABASE_PROVIDER");
    const databasePath = databaseUrl.slice(5).split("?", 1)[0];
    if (!databasePath || /(?:^|\/)dev\.db$/i.test(databasePath)) issues.push("DATABASE_URL must not point at the development database in production");
    else if (!databasePath.startsWith("/")) warnings.push("DATABASE_URL uses a relative SQLite path; mount and back up that working directory explicitly");
  } else issues.push("DATABASE_URL must use a PostgreSQL URL or SQLite file: protocol");

  for (const name of ["SITE_CREDENTIALS_KEY", "TWO_FACTOR_KEY"] as const) {
    const configured = value(env, name);
    if (configured && !isBase64Key(configured, [32])) issues.push(`${name} must be a base64-encoded 32-byte key`);
  }
  const actionKey = value(env, "NEXT_SERVER_ACTIONS_ENCRYPTION_KEY");
  if (actionKey && !isBase64Key(actionKey, [16, 24, 32])) {
    issues.push("NEXT_SERVER_ACTIONS_ENCRYPTION_KEY must be a base64-encoded 16, 24, or 32-byte key");
  }

  // Reset links, share links, and sign-in callbacks are built from it, never from the request's Host.
  const authUrl = value(env, "AUTH_URL");
  if (authUrl) validatePublicUrl(authUrl, issues);
  else issues.push("AUTH_URL is required: the public HTTPS origin readers use, such as https://read.example.com");
  const metricsToken = value(env, "WALLABY_METRICS_TOKEN");
  if (metricsToken && (metricsToken.length < 32 || looksLikePlaceholder(metricsToken))) issues.push("WALLABY_METRICS_TOKEN must be a non-placeholder secret of at least 32 characters when set");
  validateBoolean(env, "WALLABY_BOT_PROFILES", issues);
  validateBoolean(env, "WALLABY_BROWSER_RENDER", issues);
  validateBoolean(env, "WALLABY_ARCHIVE_FALLBACK", issues);
  const proxyHops = value(env, "WALLABY_TRUSTED_PROXY_HOPS");
  if (proxyHops && !/^(?:[0-9]|10)$/.test(proxyHops)) issues.push("WALLABY_TRUSTED_PROXY_HOPS must be a whole number from 0 to 10");
  validateSmtp(env, issues, warnings);
  validateSendmail(env, issues);
  validateStudio(env, issues, warnings);

  if (issues.length) throw new ProductionConfigurationError(issues);
  return { warnings };
}

function validatePublicUrl(input: string, issues: string[]): void {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1";
    if (url.protocol !== "https:" && !local) issues.push("AUTH_URL must use HTTPS outside localhost");
    if (url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
      issues.push("AUTH_URL must be a clean public origin without path, credentials, query, or fragment");
    }
  } catch {
    issues.push("AUTH_URL must be a valid HTTP(S) URL when provided");
  }
}

function validateBoolean(env: Environment, name: string, issues: string[]): void {
  const configured = value(env, name)?.toLowerCase();
  if (configured && !["1", "0", "true", "false", "yes", "no", "on", "off"].includes(configured)) {
    issues.push(`${name} must be a recognized boolean value`);
  }
}

function validateSendmail(env: Environment, issues: string[]): void {
  const url = value(env, "SENDMAIL_URL");
  if (Boolean(url) !== Boolean(value(env, "SENDMAIL_TOKEN"))) {
    issues.push("SENDMAIL_URL and SENDMAIL_TOKEN must be provided together");
  }
  if (!url) return;
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error();
  } catch {
    issues.push("SENDMAIL_URL must be an http(s) origin such as http://172.30.0.1:10025");
  }
}

function validateSmtp(env: Environment, issues: string[], warnings: string[]): void {
  const names = ["TWO_FACTOR_SMTP_HOST", "TWO_FACTOR_SMTP_PORT", "TWO_FACTOR_SMTP_SECURITY", "TWO_FACTOR_SMTP_USER", "TWO_FACTOR_SMTP_PASSWORD", "TWO_FACTOR_EMAIL_FROM"] as const;
  if (!names.some((name) => value(env, name))) return;
  if (!value(env, "TWO_FACTOR_SMTP_HOST")) issues.push("TWO_FACTOR_SMTP_HOST is required when email two-factor settings are present");
  if (!value(env, "TWO_FACTOR_EMAIL_FROM")) issues.push("TWO_FACTOR_EMAIL_FROM is required when email two-factor settings are present");
  const port = value(env, "TWO_FACTOR_SMTP_PORT");
  if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65_535)) issues.push("TWO_FACTOR_SMTP_PORT must be an integer from 1 to 65535");
  const security = value(env, "TWO_FACTOR_SMTP_SECURITY")?.toLowerCase();
  if (security && !["tls", "starttls", "none"].includes(security)) issues.push("TWO_FACTOR_SMTP_SECURITY must be tls, starttls, or none");
  if (security === "none") warnings.push("TWO_FACTOR_SMTP_SECURITY=none sends sign-in codes, reset links, and the mail password unencrypted; use it only for a mail server on the same host or private network");
  if (Boolean(value(env, "TWO_FACTOR_SMTP_USER")) !== Boolean(value(env, "TWO_FACTOR_SMTP_PASSWORD"))) {
    issues.push("TWO_FACTOR_SMTP_USER and TWO_FACTOR_SMTP_PASSWORD must be provided together");
  }
}

function isBase64Key(input: string, byteLengths: number[]): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(input) || input.length % 4 !== 0) return false;
  try { return byteLengths.includes(Buffer.from(input, "base64").length); }
  catch { return false; }
}

function looksLikePlaceholder(input: string): boolean {
  return /replace[-_ ]?with|change[-_ ]?me|example|placeholder/i.test(input);
}

function value(env: Environment, name: string): string | undefined {
  return env[name]?.trim() || undefined;
}

/** Wallaby Studio's providers are optional, but each one is either set up completely or not at all. */
function validateStudio(env: Environment, issues: string[], warnings: string[]): void {
  validateBoolean(env, "WALLABY_AI_FALLBACKS", issues);
  const stripeKey = value(env, "STRIPE_SECRET_KEY");
  const webhookSecret = value(env, "STRIPE_WEBHOOK_SECRET");
  if (Boolean(stripeKey) !== Boolean(webhookSecret)) issues.push("STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET must be provided together");
  if (stripeKey) {
    if (!value(env, "STRIPE_PRICE_PLUS") && !value(env, "STRIPE_PRICE_PRO")) warnings.push("Stripe is configured without STRIPE_PRICE_PLUS or STRIPE_PRICE_PRO, so no plan can be bought");
    if (stripeKey.startsWith("sk_test_")) warnings.push("STRIPE_SECRET_KEY is a test-mode key; payments are not real");
  }
  validateTextProvider(env, issues);
  const imageEndpoint = value(env, "WALLABY_IMAGE_ENDPOINT");
  if (imageEndpoint) {
    let url: URL | null = null;
    try { url = new URL(imageEndpoint); } catch { /* reported below */ }
    if (url?.protocol !== "https:") issues.push("WALLABY_IMAGE_ENDPOINT must be an HTTPS URL");
    if (!value(env, "WALLABY_IMAGE_MODEL")) issues.push("WALLABY_IMAGE_ENDPOINT needs WALLABY_IMAGE_MODEL");
  }
  const imageSize = value(env, "WALLABY_IMAGE_SIZE");
  if (imageSize && !/^\d{3,4}x\d{3,4}$/.test(imageSize)) issues.push("WALLABY_IMAGE_SIZE must look like 1536x1024");
  const studioWanted = imageEndpoint || stripeKey;
  if (studioWanted && !selectedTextProvider(env)) warnings.push("Wallaby Studio's summaries, questions, and documents need an AI provider (see WALLABY_AI_PROVIDER)");
}

/** An explicitly chosen provider must be complete; an unset one is picked from whatever is configured. */
function validateTextProvider(env: Environment, issues: string[]): void {
  validateBoolean(env, "WALLABY_AI_REASONING", issues);
  const chosen = value(env, "WALLABY_AI_PROVIDER")?.toLowerCase();
  // "none" turns Studio's text features off even when provider credentials are in the environment.
  if (chosen === "none") return;
  if (chosen && !(textProviderIds as readonly string[]).includes(chosen)) {
    issues.push(`WALLABY_AI_PROVIDER must be one of ${textProviderIds.join(", ")}, or none`);
    return;
  }
  const endpoint = value(env, "AZURE_OPENAI_ENDPOINT");
  if (endpoint) {
    let url: URL | null = null;
    try { url = new URL(endpoint); } catch { /* reported below */ }
    if (url?.protocol !== "https:") issues.push("AZURE_OPENAI_ENDPOINT must be an HTTPS URL");
  }
  if (chosen === "anthropic" && !value(env, "ANTHROPIC_API_KEY") && !value(env, "ANTHROPIC_AUTH_TOKEN")) issues.push("WALLABY_AI_PROVIDER=anthropic needs ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN");
  if (chosen === "azure-openai" && !(endpoint && (value(env, "AZURE_OPENAI_DEPLOYMENT") || value(env, "WALLABY_AI_MODEL")))) issues.push("WALLABY_AI_PROVIDER=azure-openai needs AZURE_OPENAI_ENDPOINT and AZURE_OPENAI_DEPLOYMENT");
  if (chosen === "openai" && !(value(env, "OPENAI_API_KEY") && value(env, "WALLABY_AI_MODEL"))) issues.push("WALLABY_AI_PROVIDER=openai needs OPENAI_API_KEY and WALLABY_AI_MODEL");
  if (!chosen && value(env, "OPENAI_API_KEY") && !value(env, "WALLABY_AI_MODEL")) issues.push("OPENAI_API_KEY needs WALLABY_AI_MODEL, the model to use");
}
