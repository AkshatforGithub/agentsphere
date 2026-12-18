import net from "node:net";
import { Pool, types, type PoolClient } from "pg";

// bigint ids and counts fit comfortably in a JS number here
types.setTypeParser(20, (v) => Number(v));

// give slow networks time to fall back from IPv6 to IPv4
net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

const globalForPool = globalThis as unknown as { pool?: Pool };

export const pool =
  globalForPool.pool ??
  new Pool({ connectionString: process.env.DATABASE_URL, max: 10, idleTimeoutMillis: 60_000 });

if (process.env.NODE_ENV !== "production") globalForPool.pool = pool;

export async function query<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
  const res = await pool.query(text, params);
  return res.rows as T[];
}

export async function tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
