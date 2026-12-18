import type { PoolClient } from "pg";
import { AppError } from "./errors";
import { securityEvent } from "./audit";

type Q = { query: PoolClient["query"] };

export type Quota = { plan_id: string; status: string; monthly_tokens: number; runs_per_day: number; max_cost_per_run: number; max_steps: number; tokens_used: number; runs_today: number; cost_month: number };

/** Plan limits plus usage so far this month / today. */
export async function quotaFor(db: Q, tenantId: string): Promise<Quota> {
  const { rows: [q] } = await db.query(
    `SELECT t.plan_id, t.status, p.monthly_tokens, p.runs_per_day, p.max_cost_per_run::float8 AS max_cost_per_run, p.max_steps,
       (SELECT coalesce(sum(tokens_in + tokens_out), 0)::int FROM usage_events u WHERE u.tenant_id = t.id AND u.created_at >= date_trunc('month', now())) AS tokens_used,
       (SELECT coalesce(sum(cost_usd), 0)::float8 FROM usage_events u WHERE u.tenant_id = t.id AND u.created_at >= date_trunc('month', now())) AS cost_month,
       (SELECT count(*)::int FROM runs r WHERE r.tenant_id = t.id AND r.created_at >= date_trunc('day', now())) AS runs_today
     FROM tenants t JOIN plans p ON p.id = t.plan_id WHERE t.id = $1`,
    [tenantId],
  );
  return q as Quota;
}

/** Refuses model calls for suspended tenants or when the monthly token quota is used up. */
export async function assertCanSpend(db: Q, tenantId: string, runId: number | null = null) {
  const q = await quotaFor(db, tenantId);
  if (q.status !== "active") throw new AppError(403, "TENANT_SUSPENDED", "This workspace is suspended by the platform");
  if (q.tokens_used >= q.monthly_tokens) {
    await securityEvent(db, tenantId, "quota", { tokens_used: q.tokens_used, monthly_tokens: q.monthly_tokens }, runId);
    throw new AppError(429, "QUOTA_EXCEEDED", "Monthly token quota is used up; upgrade the plan or wait for the next period");
  }
  return q;
}

export async function recordUsage(db: Q, u: { tenantId: string; runId: number | null; agentId: number | null; provider: string; model: string; tokensIn: number; tokensOut: number; costUsd: number }) {
  await db.query(
    "INSERT INTO usage_events (tenant_id, run_id, agent_id, provider, model, tokens_in, tokens_out, cost_usd) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    [u.tenantId, u.runId, u.agentId, u.provider, u.model, u.tokensIn, u.tokensOut, u.costUsd],
  );
}
