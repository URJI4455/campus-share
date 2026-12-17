import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";

const localDir = path.resolve(process.cwd(), "uploads");
const hasR2 = Boolean(
  process.env.R2_ENDPOINT &&
  process.env.R2_BUCKET &&
  process.env.R2_ACCESS_KEY_ID &&
  process.env.R2_SECRET_ACCESS_KEY,
);
const s3 = hasR2
  ? new S3Client({
      region: "auto",
      endpoint: process.env.R2_ENDPOINT,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID!,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
      },
    })
  : undefined;

export async function putObject(
  key: string,
  body: Buffer,
  contentType: string,
) {
  if (s3)
    await s3.send(
      new PutObjectCommand({
        Bucket: process.env.R2_BUCKET!,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: "private, no-store",
      }),
    );
  else {
    await mkdir(localDir, { recursive: true });
    await writeFile(path.join(localDir, key), body);
  }
}
export async function getObject(key: string) {
  if (s3) {
    const response = await s3.send(
      new GetObjectCommand({ Bucket: process.env.R2_BUCKET!, Key: key }),
    );
    const chunks: Buffer[] = [];
    for await (const c of response.Body as any) chunks.push(Buffer.from(c));
    return Buffer.concat(chunks);
  }
  return readFile(path.join(localDir, key));
}
export async function deleteObject(key: string) {
  if (s3)
    await s3.send(
      new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET!, Key: key }),
    );
  else {
    try {
      const { unlink } = await import("node:fs/promises");
      await unlink(path.join(localDir, key));
    } catch {}
  }
}
export function storageMode() {
  return s3 ? "r2" : "local-development";
}
