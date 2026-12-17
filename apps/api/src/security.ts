import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export function opaqueToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}
export function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
export function equalHash(token: string, hash: string) {
  const a = Buffer.from(tokenHash(token), "hex");
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
export function identityDigest(
  universityId: string,
  normalizedStudentId: string,
) {
  const key = process.env.IDENTITY_HMAC_KEY;
  if (!key) throw new Error("IDENTITY_HMAC_KEY must be configured");
  return createHmac("sha256", key)
    .update(`${universityId}:${normalizedStudentId}`)
    .digest("hex");
}
export function normalizeStudentId(value: string) {
  // HU production formats must be confirmed; this conservative normalizer only trims and folds case.
  return value.trim().toUpperCase().replace(/\s+/g, " ");
}
export function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}
export function normalizeUsername(value: string) {
  return value.trim().toLowerCase();
}
export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function encryptSecret(value: string) {
  const key = createHash("sha256")
    .update(process.env.DATA_ENCRYPTION_KEY ?? "")
    .digest();
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(value, "utf8"), c.final()]);
  return `${iv.toString("hex")}:${c.getAuthTag().toString("hex")}:${body.toString("hex")}`;
}
export function decryptSecret(value: string) {
  const [iv, tag, cipher] = value.split(":");
  const key = createHash("sha256")
    .update(process.env.DATA_ENCRYPTION_KEY ?? "")
    .digest();
  if (!iv || !tag || !cipher) throw new Error("Invalid encrypted secret");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "hex"));
  d.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([
    d.update(Buffer.from(cipher, "hex")),
    d.final(),
  ]).toString();
}
function base32(bytes: Buffer) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0,
    value = 0,
    out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(input: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0,
    value = 0;
  const out: number[] = [];
  for (const ch of input.replace(/=+$/, "").toUpperCase()) {
    const n = alphabet.indexOf(ch);
    if (n < 0) throw new Error("Invalid base32 secret");
    value = (value << 5) | n;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
export function newTotpSecret() {
  return base32(randomBytes(20));
}
export function verifyTotp(secret: string, code: string, now = Date.now()) {
  if (!/^\d{6}$/.test(code)) return false;
  const key = unbase32(secret);
  const step = Math.floor(now / 30000);
  for (const delta of [-1, 0, 1]) {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step + delta));
    const h = createHmac("sha1", key).update(counter).digest();
    const offset = h[h.length - 1]! & 15;
    const value = (h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
    if (String(value).padStart(6, "0") === code) return true;
  }
  return false;
}
export function totpUri(secret: string, email: string) {
  return `otpauth://totp/Campus%20Share:${encodeURIComponent(email)}?secret=${secret}&issuer=Campus%20Share&algorithm=SHA1&digits=6&period=30`;
}
