import { describe, expect, it } from "vitest";

import { ProductionConfigurationError, validateProductionEnvironment } from "@/lib/production-config";

const valid = {
  AUTH_SECRET: "a-production-secret-that-is-longer-than-thirty-two-characters",
  DATABASE_URL: "file:/srv/wallaby/wallaby.db",
  AUTH_URL: "https://reader.example.test",
};

describe("production configuration", () => {
  it("accepts PostgreSQL and rejects malformed URLs and mismatched provider builds", () => {
    const postgres = { ...valid, DATABASE_URL: "postgresql://wallaby:test-password@postgres:5432/wallaby", DATABASE_PROVIDER: "postgresql" };
    expect(validateProductionEnvironment(postgres)).toEqual({ warnings: [] });
    expect(() => validateProductionEnvironment({ ...postgres, DATABASE_URL: "postgresql://postgres/" })).toThrow(/valid PostgreSQL/);
    expect(() => validateProductionEnvironment({ ...postgres, DATABASE_PROVIDER: "sqlite" })).toThrow(/does not match/);
    expect(() => validateProductionEnvironment({ ...valid, DATABASE_PROVIDER: "postgresql" })).toThrow(/does not match/);
  });
  it("requires each Studio provider to be set up completely", () => {
    const studio = { ...valid, ANTHROPIC_API_KEY: "key", AUTH_URL: "https://wallaby.example", WALLABY_IMAGE_ENDPOINT: "https://images.example/mai/v1/images/generations", WALLABY_IMAGE_MODEL: "MAI", STRIPE_SECRET_KEY: "sk_live_x", STRIPE_WEBHOOK_SECRET: "whsec_x", STRIPE_PRICE_PLUS: "price_1" };
    expect(validateProductionEnvironment(studio)).toEqual({ warnings: [] });
    expect(validateProductionEnvironment({ ...studio, STRIPE_SECRET_KEY: "sk_test_x" }).warnings).toEqual([expect.stringMatching(/test-mode/)]);
    expect(() => validateProductionEnvironment({ ...studio, STRIPE_WEBHOOK_SECRET: "" })).toThrow(/provided together/);
    expect(() => validateProductionEnvironment({ ...studio, WALLABY_IMAGE_ENDPOINT: "http://images.example" })).toThrow(/HTTPS/);
    expect(() => validateProductionEnvironment({ ...studio, WALLABY_IMAGE_SIZE: "big" })).toThrow(/1536x1024/);
    expect(validateProductionEnvironment({ ...studio, ANTHROPIC_API_KEY: "" }).warnings).toEqual([expect.stringMatching(/WALLABY_AI_PROVIDER/)]);
  });

  it("checks the chosen AI provider is complete", () => {
    const azure = { ...valid, WALLABY_AI_PROVIDER: "azure-openai", AZURE_OPENAI_ENDPOINT: "https://r.openai.azure.com", AZURE_OPENAI_DEPLOYMENT: "gpt" };
    expect(validateProductionEnvironment(azure)).toEqual({ warnings: [] });
    expect(() => validateProductionEnvironment({ ...azure, AZURE_OPENAI_DEPLOYMENT: "" })).toThrow(/needs AZURE_OPENAI_ENDPOINT and AZURE_OPENAI_DEPLOYMENT/);
    expect(() => validateProductionEnvironment({ ...azure, AZURE_OPENAI_ENDPOINT: "http://r.openai.azure.com" })).toThrow(/must be an HTTPS URL/);
    expect(() => validateProductionEnvironment({ ...valid, WALLABY_AI_PROVIDER: "gemini" })).toThrow(/must be one of anthropic, azure-openai, openai/);
    expect(() => validateProductionEnvironment({ ...valid, WALLABY_AI_PROVIDER: "none", ANTHROPIC_AUTH_TOKEN: "token" })).not.toThrow();
    expect(() => validateProductionEnvironment({ ...valid, WALLABY_AI_PROVIDER: "openai", OPENAI_API_KEY: "k" })).toThrow(/needs OPENAI_API_KEY and WALLABY_AI_MODEL/);
    expect(() => validateProductionEnvironment({ ...valid, OPENAI_API_KEY: "k" })).toThrow(/needs WALLABY_AI_MODEL/);
    expect(() => validateProductionEnvironment({ ...valid, WALLABY_AI_REASONING: "maybe" })).toThrow(/WALLABY_AI_REASONING/);
  });

  it("accepts a minimal durable production configuration", () => {
    expect(validateProductionEnvironment(valid)).toEqual({ warnings: [] });
  });

  it("checks the number of trusted proxy hops", () => {
    expect(validateProductionEnvironment({ ...valid, WALLABY_TRUSTED_PROXY_HOPS: "2" })).toEqual({ warnings: [] });
    expect(() => validateProductionEnvironment({ ...valid, WALLABY_TRUSTED_PROXY_HOPS: "-1" })).toThrow("WALLABY_TRUSTED_PROXY_HOPS");
    expect(() => validateProductionEnvironment({ ...valid, WALLABY_TRUSTED_PROXY_HOPS: "11" })).toThrow("WALLABY_TRUSTED_PROXY_HOPS");
  });

  it("accepts the sendmail send API and rejects an incomplete or malformed pair", () => {
    expect(validateProductionEnvironment({ ...valid, SENDMAIL_URL: "http://172.30.0.1:10025", SENDMAIL_TOKEN: "a".repeat(64) }))
      .toEqual({ warnings: [] });
    expect(() => validateProductionEnvironment({ ...valid, SENDMAIL_URL: "http://172.30.0.1:10025" }))
      .toThrow(/SENDMAIL_URL and SENDMAIL_TOKEN must be provided together/);
    expect(() => validateProductionEnvironment({ ...valid, SENDMAIL_URL: "ftp://mail", SENDMAIL_TOKEN: "t" }))
      .toThrow(/SENDMAIL_URL must be an http\(s\) origin/);
  });

  it("aggregates unsafe secrets, databases, feature flags, and partial SMTP settings", () => {
    try {
      validateProductionEnvironment({
        AUTH_SECRET: "replace-with-a-long-random-value",
        DATABASE_URL: "file:./dev.db",
        SITE_CREDENTIALS_KEY: "not-base64",
        WALLABY_BROWSER_RENDER: "sometimes",
        TWO_FACTOR_SMTP_HOST: "smtp.example.test",
        TWO_FACTOR_SMTP_PORT: "70000",
        TWO_FACTOR_SMTP_USER: "mailer",
      });
      throw new Error("Expected configuration validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ProductionConfigurationError);
      expect((error as ProductionConfigurationError).issues).toEqual(expect.arrayContaining([
        expect.stringContaining("AUTH_SECRET"),
        expect.stringContaining("development database"),
        expect.stringContaining("SITE_CREDENTIALS_KEY"),
        expect.stringContaining("WALLABY_BROWSER_RENDER"),
        expect.stringContaining("TWO_FACTOR_EMAIL_FROM"),
        expect.stringContaining("TWO_FACTOR_SMTP_PORT"),
        expect.stringContaining("provided together"),
      ]));
    }
  });

  it("allows localhost HTTP but requires HTTPS for a public AUTH_URL", () => {
    expect(() => validateProductionEnvironment({ ...valid, AUTH_URL: "http://127.0.0.1:3100" })).not.toThrow();
    expect(() => validateProductionEnvironment({ ...valid, AUTH_URL: "http://reader.example.test" })).toThrow(/HTTPS/);
    expect(() => validateProductionEnvironment({ ...valid, AUTH_URL: "https://reader.example.test/auth" })).toThrow(/without path/);
  });

  it("requires AUTH_URL, a long metrics token when one is set, and warns about unencrypted mail", () => {
    expect(() => validateProductionEnvironment({ ...valid, AUTH_URL: "" })).toThrow(/AUTH_URL is required/);
    expect(() => validateProductionEnvironment({ ...valid, WALLABY_METRICS_TOKEN: "short-token" })).toThrow(/WALLABY_METRICS_TOKEN/);
    expect(validateProductionEnvironment({ ...valid, WALLABY_METRICS_TOKEN: "k".repeat(32) })).toEqual({ warnings: [] });
    const mail = { ...valid, TWO_FACTOR_SMTP_HOST: "mail.internal", TWO_FACTOR_EMAIL_FROM: "wallaby@reader.example.test" };
    expect(validateProductionEnvironment({ ...mail, TWO_FACTOR_SMTP_SECURITY: "none" }).warnings).toEqual([expect.stringMatching(/unencrypted/)]);
    expect(validateProductionEnvironment({ ...mail, TWO_FACTOR_SMTP_SECURITY: "starttls" }).warnings).toEqual([]);
  });

  it("validates optional encryption material and reports relative database storage", () => {
    const key = Buffer.alloc(32, 7).toString("base64");
    expect(validateProductionEnvironment({
      ...valid,
      DATABASE_URL: "file:./storage/wallaby.db",
      SITE_CREDENTIALS_KEY: key,
      TWO_FACTOR_KEY: key,
      NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: key,
    }).warnings).toHaveLength(1);
  });
});
