import { readFileSync } from "node:fs";
import dotenv from "dotenv";
import type { User } from "@/lib/user";

dotenv.config({ path: [".env.local", ".env"], quiet: true });

export async function resetDb() {
  const { pool } = await import("@/lib/db");
  const { finishSeed } = await import("@/lib/seed-finish");
  for (const file of ["db/schema.sql", "db/seed.sql"]) await pool.query(readFileSync(file, "utf8"));
  const c = await pool.connect();
  try { await finishSeed(c); } finally { c.release(); }
}

const u = (id: string, name: string, role: User["role"], tenant_id: string | null): User => ({ id, name, title: role, role, tenant_id });
export const users = {
  olivia: u("olivia", "Olivia Hart", "owner", "acme"),
  ben: u("ben", "Ben Okafor", "builder", "acme"),
  omar: u("omar", "Omar Haddad", "operator", "acme"),
  ada: u("ada", "Ada Lindqvist", "auditor", "acme"),
  grace: u("grace", "Grace Moreau", "owner", "globex"),
  gus: u("gus", "Gus Tanaka", "builder", "globex"),
  pat: u("pat", "Pat Rivera", "admin", null),
};

/** Expect a promise to reject with an AppError of this status (and code). */
export async function rejects(p: Promise<unknown>, status: number, code?: string) {
  try {
    await p;
  } catch (e) {
    const err = e as { status?: number; code?: string; message: string };
    if (err.status !== status || (code && err.code !== code)) throw new Error(`expected ${status} ${code ?? ""}, got ${err.status} ${err.code}: ${err.message}`);
    return err;
  }
  throw new Error(`expected ${status} ${code ?? ""}, but it succeeded`);
}
