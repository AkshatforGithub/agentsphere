import { query } from "../db";
import { permissionsOf, readTenant, requirePerm } from "../access";
import { paged, type Page } from "../validate";
import type { User } from "../user";

/** Accounts shown on the demo login page. */
export async function demoUsers() {
  return query(
    "SELECT u.id, u.name, u.title, u.role, u.tenant_id, t.name AS tenant_name FROM users u LEFT JOIN tenants t ON t.id = u.tenant_id ORDER BY t.name NULLS LAST, array_position(ARRAY['owner','builder','operator','auditor','admin'], u.role)",
  );
}

export async function me(u: User) {
  const [tenant] = u.tenant_id
    ? await query("SELECT t.id, t.name, t.status, t.plan_id, p.name AS plan_name FROM tenants t JOIN plans p ON p.id = t.plan_id WHERE t.id = $1", [u.tenant_id])
    : [null];
  return { ...u, permissions: permissionsOf(u.role), tenant };
}

export async function listTenants(u: User) {
  requirePerm(u, "view");
  const where = u.tenant_id ? "WHERE t.id = $1" : "";
  return query(
    `SELECT t.id, t.name, t.status, t.plan_id,
       (SELECT count(*)::int FROM agents a WHERE a.tenant_id = t.id) AS agents,
       (SELECT count(*)::int FROM users x WHERE x.tenant_id = t.id) AS users
     FROM tenants t ${where} ORDER BY t.name`,
    u.tenant_id ? [u.tenant_id] : [],
  );
}

export async function listUsers(u: User, url: URL) {
  const tenant = readTenant(u, url);
  return query("SELECT id, name, title, role FROM users WHERE tenant_id = $1 ORDER BY name", [tenant]);
}

export async function auditLog(u: User, url: URL, p: Page) {
  const tenant = readTenant(u, url, "audit.view");
  const params: unknown[] = [tenant];
  let w = "tenant_id = $1";
  const entity = url.searchParams.get("entity");
  if (entity) { params.push(entity); w += ` AND entity_type = $${params.length}`; }
  const [{ n }] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE ${w}`, params);
  const rows = await query(`SELECT id, actor, action, entity_type, entity_id, before, after, request_id, at FROM audit_log WHERE ${w} ORDER BY at DESC, id DESC LIMIT ${p.limit} OFFSET ${p.offset}`, params);
  return paged(rows, n, p);
}

export async function securityEvents(u: User, url: URL, p: Page) {
  const tenant = readTenant(u, url, "audit.view");
  const [{ n }] = await query<{ n: number }>("SELECT count(*)::int AS n FROM security_events WHERE tenant_id = $1", [tenant]);
  const rows = await query(`SELECT id, run_id, kind, detail, created_at FROM security_events WHERE tenant_id = $1 ORDER BY created_at DESC, id DESC LIMIT ${p.limit} OFFSET ${p.offset}`, [tenant]);
  return paged(rows, n, p);
}
