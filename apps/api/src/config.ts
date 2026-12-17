const placeholderPattern =
  /replace[-_ ]with|your[-_ ]|account_id|placeholder|change[-_ ]me|example\.(edu|com)|\[[^\]]+\]/i;

function required(env: NodeJS.ProcessEnv, key: string) {
  const value = env[key]?.trim();
  if (!value || placeholderPattern.test(value))
    throw new Error(`${key} must contain a real production value.`);
  return value;
}

export function validateProductionEnvironment(env = process.env) {
  if (env.NODE_ENV !== "production") return;

  const databaseUrl = required(env, "DATABASE_URL");
  let database: URL;
  try {
    database = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
  }
  if (
    !["postgres:", "postgresql:"].includes(database.protocol) ||
    !database.hostname ||
    !database.username ||
    !database.password ||
    ["localhost", "127.0.0.1", "::1"].includes(database.hostname)
  )
    throw new Error(
      "DATABASE_URL must point to a remote PostgreSQL database with credentials.",
    );

  const keys = [
    "COOKIE_SECRET",
    "DATA_ENCRYPTION_KEY",
    "IDENTITY_HMAC_KEY",
  ].map((name) => [name, required(env, name)] as const);
  for (const [name, value] of keys)
    if (!/^[a-f0-9]{64}$/i.test(value))
      throw new Error(`${name} must be a randomly generated 32-byte hex key.`);
  if (new Set(keys.map(([, value]) => value)).size !== keys.length)
    throw new Error(
      "Cookie, encryption, and identity HMAC keys must be distinct.",
    );

  required(env, "RESEND_API_KEY");
  const sender = required(env, "EMAIL_FROM");
  const senderAddress = sender.match(/<([^<>]+)>/)?.[1] ?? sender;
  if (
    !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(senderAddress) ||
    /example\.(edu|com)$/i.test(senderAddress)
  )
    throw new Error("EMAIL_FROM must use a real, verified sender domain.");

  const webOrigin = required(env, "WEB_ORIGIN");
  let origin: URL;
  try {
    origin = new URL(webOrigin);
  } catch {
    throw new Error("WEB_ORIGIN must be an HTTPS origin.");
  }
  if (
    origin.protocol !== "https:" ||
    origin.origin !== webOrigin.replace(/\/$/, "")
  )
    throw new Error("WEB_ORIGIN must be an HTTPS origin without a path.");

  const endpoint = required(env, "R2_ENDPOINT");
  let r2: URL;
  try {
    r2 = new URL(endpoint);
  } catch {
    throw new Error("R2_ENDPOINT must be a Cloudflare R2 HTTPS endpoint.");
  }
  if (
    r2.protocol !== "https:" ||
    !r2.hostname.endsWith(".r2.cloudflarestorage.com")
  )
    throw new Error("R2_ENDPOINT must be a Cloudflare R2 HTTPS endpoint.");

  required(env, "R2_BUCKET");
  required(env, "R2_ACCESS_KEY_ID");
  required(env, "R2_SECRET_ACCESS_KEY");
}
