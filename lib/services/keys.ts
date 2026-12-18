import { z } from "zod";
import { pool, query, tx } from "../db";
import { readTenant, writeTenant } from "../access";
import { audit, securityEvent } from "../audit";
import { AppError, notFound } from "../errors";
import { parse } from "../validate";
import { randomToken, sha256 } from "../security/crypto";
import type { User } from "../user";

export const SCOPES = ["agents:run", "knowledge:read", "usage:read"] as const;
export type Scope = (typeof SCOPES)[number];
export type KeyPrincipal = { keyId: number; tenantId: string; scopes: Scope[]; name: string };

export async function listKeys(u: User, url: URL) {
  const tenant = readTenant(u, url);
  return query(
    "SELECT id, name, prefix, scopes, created_by, created_at, last_used_at, revoked_at FROM api_keys WHERE tenant_id = $1 ORDER BY revoked_at NULLS FIRST, id DESC",
    [tenant],
  );
}

const CreateKey = z.object({ name: z.string().trim().min(2).max(60), scopes: z.array(z.enum(SCOPES)).min(1).max(3) });

/** The plain key is shown once; only its SHA-256 hash is stored. */
export async function createKey(u: User, input: unknown) {
  const tenant = writeTenant(u, "keys.manage");
  const v = parse(CreateKey, input);
  const plain = `ask_${randomToken(32)}`;
  return tx(async (c) => {
    const { rows: [k] } = await c.query(
      "INSERT INTO api_keys (tenant_id, name, prefix, key_hash, scopes, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
      [tenant, v.name, plain.slice(0, 10), sha256(plain), [...new Set(v.scopes)], u.id],
    );
    await audit(c, tenant, u.id, "api_key.create", "api_key", k.id, null, { name: v.name, scopes: v.scopes });
    return { id: k.id, name: v.name, scopes: v.scopes, key: plain };
  });
}

export async function revokeKey(u: User, id: number) {
  const tenant = writeTenant(u, "keys.manage");
  return tx(async (c) => {
    const { rows: [k] } = await c.query("UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND tenant_id = $2 AND revoked_at IS NULL RETURNING id", [id, tenant]);
    if (!k) throw notFound("Active key not found");
    await audit(c, tenant, u.id, "api_key.revoke", "api_key", id);
    return { id, revoked: true };
  });
}

/** Resolves `Authorization: Bearer ask_...` and checks the scope. Bad keys are logged without the key itself. */
export async function keyPrincipal(req: Request, scope: Scope): Promise<KeyPrincipal> {
  const m = req.headers.get("authorization")?.match(/^Bearer\s+(ask_[A-Za-z0-9]{32})$/);
  if (!m) throw new AppError(401, "INVALID_KEY", "Send a valid API key as Authorization: Bearer ask_…");
  const [k] = await query<{ id: number; tenant_id: string; scopes: Scope[]; name: string; revoked_at: Date | null; status: string }>(
    "SELECT k.id, k.tenant_id, k.scopes, k.name, k.revoked_at, t.status FROM api_keys k JOIN tenants t ON t.id = k.tenant_id WHERE k.key_hash = $1",
    [sha256(m[1])],
  );
  if (!k || k.revoked_at) {
    await securityEvent(pool, k?.tenant_id ?? null, "invalid_key", { prefix: m[1].slice(0, 10), revoked: Boolean(k?.revoked_at) });
    throw new AppError(401, "INVALID_KEY", "This API key is invalid or revoked");
  }
  if (!k.scopes.includes(scope)) throw new AppError(403, "MISSING_SCOPE", `This key lacks the ${scope} scope`);
  if (k.status !== "active") throw new AppError(403, "TENANT_SUSPENDED", "This workspace is suspended by the platform");
  await pool.query("UPDATE api_keys SET last_used_at = now() WHERE id = $1", [k.id]);
  return { keyId: k.id, tenantId: k.tenant_id, scopes: k.scopes, name: k.name };
}
