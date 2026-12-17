import "../env.js";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const migrationsDir = path.resolve(process.cwd(), "../../database/migrations");
try {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const files = (await readdir(migrationsDir))
    .filter((x) => x.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const exists = await pool.query(
      "SELECT 1 FROM schema_migrations WHERE name=$1",
      [file],
    );
    if (exists.rowCount) continue;
    await pool.query(await readFile(path.join(migrationsDir, file), "utf8"));
    await pool.query("INSERT INTO schema_migrations(name) VALUES($1)", [file]);
    console.log(`applied ${file}`);
  }
  await pool.query(
    "INSERT INTO schema_migrations(name) VALUES('001_initial.sql') ON CONFLICT DO NOTHING",
  );
} finally {
  await pool.end();
}
