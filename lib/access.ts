import { badRequest, forbidden } from "./errors";
import type { Role, User } from "./user";

export type Permission =
  | "view" | "audit.view" | "agents.edit" | "prompts.edit" | "prompts.review" | "tools.edit" | "secrets.manage"
  | "knowledge.edit" | "runs.create" | "runs.cancel" | "approvals.decide" | "workflows.edit" | "workflows.run"
  | "billing.manage" | "keys.manage" | "ops.manage";

const MATRIX: Record<Role, Permission[]> = {
  owner: ["view", "audit.view", "agents.edit", "prompts.edit", "prompts.review", "tools.edit", "secrets.manage", "knowledge.edit", "runs.create", "runs.cancel", "approvals.decide", "workflows.edit", "workflows.run", "billing.manage", "keys.manage"],
  builder: ["view", "agents.edit", "prompts.edit", "tools.edit", "knowledge.edit", "runs.create", "runs.cancel", "workflows.edit"],
  operator: ["view", "runs.create", "runs.cancel", "approvals.decide", "workflows.run"],
  auditor: ["view", "audit.view"],
  admin: ["view", "audit.view", "ops.manage"],
};

export const permissionsOf = (role: Role) => MATRIX[role];
export const can = (u: Pick<User, "role">, p: Permission) => MATRIX[u.role].includes(p);

export function requirePerm(u: User, p: Permission) {
  if (!can(u, p)) throw forbidden();
}

/**
 * The tenant a write applies to: always the caller's own tenant. Platform admins have no tenant and
 * so can never change tenant data.
 */
export function writeTenant(u: User, p: Permission): string {
  requirePerm(u, p);
  if (!u.tenant_id) throw forbidden("Platform admins can't change tenant data");
  return u.tenant_id;
}

/** The tenant a read applies to: the caller's own; a platform admin picks one with ?tenant=. */
export function readTenant(u: User, url?: URL, p: Permission = "view"): string {
  requirePerm(u, p);
  if (u.tenant_id) return u.tenant_id;
  const t = url?.searchParams.get("tenant");
  if (!t) throw badRequest("Pick a tenant with ?tenant=");
  return t;
}
