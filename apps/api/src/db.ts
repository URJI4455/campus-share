import { readFileSync } from "node:fs";
import pg from "pg";

const { Pool } = pg;

function getDatabaseSslConfig() {
  if (process.env.DATABASE_SSL !== "true") {
    return undefined;
  }

  const caPath = process.env.DATABASE_SSL_CA_PATH;
  if (!caPath) {
    throw new Error(
      "DATABASE_SSL_CA_PATH must point to the Supabase CA certificate when DATABASE_SSL=true.",
    );
  }

  return {
    ca: readFileSync(caPath, "utf8"),
    rejectUnauthorized: true,
  };
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.DB_POOL_SIZE ?? 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  ssl: getDatabaseSslConfig(),
});

export async function query<
  T extends pg.QueryResultRow = Record<string, unknown>,
>(text: string, values: unknown[] = []) {
  return pool.query<T>(text, values);
}

export async function transaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
