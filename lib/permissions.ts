// Pure permission matrix, shared by the server (lib/access.ts) and the UI.
export type Role = "owner" | "builder" | "operator" | "auditor" | "admin";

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
export const can = (u: { role: Role }, p: Permission) => MATRIX[u.role].includes(p);
