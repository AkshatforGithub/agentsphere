import { badRequest, forbidden } from "./errors";
import { can, type Permission } from "./permissions";
import type { User } from "./user";

export { can, permissionsOf, type Permission } from "./permissions";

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
