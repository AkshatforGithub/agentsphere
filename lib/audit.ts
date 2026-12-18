import type { PoolClient } from "pg";
import { currentRequestId } from "./errors";

export async function audit(
  client: PoolClient,
  tenantId: string | null,
  actor: string | null,
  action: string,
  entityType: string,
  entityId: string | number,
  before: unknown = null,
  after: unknown = null,
) {
  await client.query(
    "INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id, before, after, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    [tenantId, actor, action, entityType, String(entityId), before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after), currentRequestId()],
  );
}

type Q = { query: (text: string, params?: unknown[]) => Promise<unknown> };

export type SecurityKind = "prompt_injection" | "tool_blocked" | "cross_tenant" | "redaction" | "loop_guard" | "quota" | "cost_cap" | "step_cap" | "malformed_output" | "invalid_key";

/** Security-relevant events feed the ops alerts. */
export async function securityEvent(db: Q, tenantId: string | null, kind: SecurityKind, detail: Record<string, unknown> = {}, runId: number | null = null) {
  await db.query("INSERT INTO security_events (tenant_id, run_id, kind, detail) VALUES ($1, $2, $3, $4)", [tenantId, runId, kind, JSON.stringify(detail)]);
}
