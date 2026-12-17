import { describe, expect, it } from "vitest";
import { validateProductionEnvironment } from "./config.js";

const valid = {
  NODE_ENV: "production",
  DATABASE_URL:
    "postgresql://postgres.hu-project:password@aws-0-eu-west-1.pooler.supabase.com:5432/postgres",
  COOKIE_SECRET: "1".repeat(64),
  DATA_ENCRYPTION_KEY: "2".repeat(64),
  IDENTITY_HMAC_KEY: "3".repeat(64),
  RESEND_API_KEY: "re_live_key_from_provider_123456",
  EMAIL_FROM: "Campus Share <no-reply@campus-share.org>",
  WEB_ORIGIN: "https://campus-share-web.onrender.com",
  R2_ENDPOINT: "https://account123.r2.cloudflarestorage.com",
  R2_BUCKET: "campus-share-media",
  R2_ACCESS_KEY_ID: "real-access-key-id-12345",
  R2_SECRET_ACCESS_KEY: "real-secret-access-key-12345",
} satisfies NodeJS.ProcessEnv;

describe("production environment validation", () => {
  it("accepts configured Supabase, Render, email, and R2 values", () => {
    expect(() => validateProductionEnvironment(valid)).not.toThrow();
  });

  it("does not apply production requirements to development", () => {
    expect(() =>
      validateProductionEnvironment({ NODE_ENV: "development" }),
    ).not.toThrow();
  });

  it("rejects copied example secrets", () => {
    expect(() =>
      validateProductionEnvironment({
        ...valid,
        COOKIE_SECRET: "replace-with-64-hex-characters",
      }),
    ).toThrow("COOKIE_SECRET must contain a real production value.");
  });

  it("rejects weakly formatted cryptographic keys", () => {
    expect(() =>
      validateProductionEnvironment({ ...valid, DATA_ENCRYPTION_KEY: "short" }),
    ).toThrow(
      "DATA_ENCRYPTION_KEY must be a randomly generated 32-byte hex key.",
    );
  });

  it("rejects repeated cryptographic keys", () => {
    expect(() =>
      validateProductionEnvironment({
        ...valid,
        DATA_ENCRYPTION_KEY: valid.COOKIE_SECRET,
      }),
    ).toThrow("must be distinct");
  });

  it("requires a remote PostgreSQL URL", () => {
    expect(() =>
      validateProductionEnvironment({
        ...valid,
        DATABASE_URL: "postgresql://user:password@localhost:5432/app",
      }),
    ).toThrow("remote PostgreSQL database");
  });

  it("requires an HTTPS site origin", () => {
    expect(() =>
      validateProductionEnvironment({
        ...valid,
        WEB_ORIGIN: "http://localhost:5173",
      }),
    ).toThrow("WEB_ORIGIN must be an HTTPS origin");
  });

  it("rejects a placeholder R2 endpoint", () => {
    expect(() =>
      validateProductionEnvironment({
        ...valid,
        R2_ENDPOINT: "https://ACCOUNT_ID.r2.cloudflarestorage.com",
      }),
    ).toThrow("R2_ENDPOINT must contain a real production value.");
  });
});
