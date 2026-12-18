import { z } from "zod";
import { pool, query, tx } from "../db";
import { readTenant, writeTenant } from "../access";
import { audit } from "../audit";
import { badRequest, conflict, notFound } from "../errors";
import { parse } from "../validate";
import { quotaFor } from "../usage";
import type { User } from "../user";

/** Model cost is billed at cost plus a 20% platform margin, in cents. */
const MARKUP = 1.2;
const usageCents = (costUsd: number) => Math.ceil(costUsd * MARKUP * 100);

export async function usageSummary(u: User, url: URL) {
  const tenant = readTenant(u, url);
  const q = await quotaFor(pool, tenant);
  const [daily, byAgent, byProvider, plans, invoices] = await Promise.all([
    query(
      `SELECT to_char(d, 'YYYY-MM-DD') AS day, coalesce(sum(e.tokens_in + e.tokens_out), 0)::int AS tokens, coalesce(sum(e.cost_usd), 0)::float8 AS cost_usd
       FROM generate_series(date_trunc('day', now()) - interval '13 days', date_trunc('day', now()), interval '1 day') d
       LEFT JOIN usage_events e ON e.tenant_id = $1 AND e.created_at >= d AND e.created_at < d + interval '1 day'
       GROUP BY d ORDER BY d`,
      [tenant],
    ),
    query(
      `SELECT coalesce(a.name, 'Playground') AS agent, sum(e.tokens_in + e.tokens_out)::int AS tokens, sum(e.cost_usd)::float8 AS cost_usd, count(DISTINCT e.run_id)::int AS runs
       FROM usage_events e LEFT JOIN agents a ON a.id = e.agent_id
       WHERE e.tenant_id = $1 AND e.created_at >= date_trunc('month', now()) GROUP BY 1 ORDER BY 2 DESC`,
      [tenant],
    ),
    query(
      "SELECT provider, model, sum(tokens_in)::int AS tokens_in, sum(tokens_out)::int AS tokens_out, sum(cost_usd)::float8 AS cost_usd FROM usage_events WHERE tenant_id = $1 AND created_at >= date_trunc('month', now()) GROUP BY 1, 2 ORDER BY 1",
      [tenant],
    ),
    query("SELECT id, name, price_cents, monthly_tokens, runs_per_day, max_cost_per_run::float8 AS max_cost_per_run, max_steps FROM plans ORDER BY price_cents"),
    query("SELECT id, period, plan_id, base_cents, usage_cents, total_cents, tokens, runs, status, created_at FROM invoices WHERE tenant_id = $1 ORDER BY period DESC", [tenant]),
  ]);
  const plan = (plans as { id: string; price_cents: number }[]).find((p) => p.id === q.plan_id)!;
  const [{ runs_month }] = await query<{ runs_month: number }>("SELECT count(*)::int AS runs_month FROM runs WHERE tenant_id = $1 AND created_at >= date_trunc('month', now())", [tenant]);
  return {
    quota: { ...q, runs_month, token_pct: Math.round((q.tokens_used / q.monthly_tokens) * 1000) / 10 },
    preview: { period: new Date().toISOString().slice(0, 7), base_cents: plan.price_cents, usage_cents: usageCents(q.cost_month), total_cents: plan.price_cents + usageCents(q.cost_month) },
    daily, byAgent, byProvider, plans, invoices,
  };
}

const ChangePlan = z.object({ plan_id: z.string().min(1).max(20) });

/** Simulated subscription change. A downgrade is refused if this month's usage already exceeds the new plan. */
export async function changePlan(u: User, input: unknown) {
  const tenant = writeTenant(u, "billing.manage");
  const v = parse(ChangePlan, input);
  return tx(async (c) => {
    const { rows: [t] } = await c.query("SELECT plan_id FROM tenants WHERE id = $1 FOR UPDATE", [tenant]);
    const { rows: [p] } = await c.query("SELECT id, monthly_tokens, max_steps, max_cost_per_run::float8 AS max_cost_per_run FROM plans WHERE id = $1", [v.plan_id]);
    if (!p) throw notFound("Plan not found");
    if (t.plan_id === p.id) throw conflict("SAME_PLAN", "You are already on this plan");
    const q = await quotaFor(c, tenant);
    if (q.tokens_used > p.monthly_tokens) throw badRequest(`This month's usage (${q.tokens_used} tokens) is above the ${p.id} plan's ${p.monthly_tokens} token quota`);
    await c.query("UPDATE tenants SET plan_id = $2 WHERE id = $1", [tenant, p.id]);
    // keep agent limits inside the new plan
    await c.query("UPDATE agents SET max_steps = LEAST(max_steps, $2), max_cost_usd = LEAST(max_cost_usd, $3) WHERE tenant_id = $1", [tenant, p.max_steps, p.max_cost_per_run]);
    await audit(c, tenant, u.id, "plan.change", "tenant", tenant, { plan_id: t.plan_id }, { plan_id: p.id });
    return { plan_id: p.id, previous: t.plan_id };
  });
}

const Period = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/) });

/**
 * Issues the simulated invoice for a month from recorded usage. One invoice per tenant and month
 * (unique key), so issuing twice returns the existing invoice.
 */
export async function issueInvoice(u: User, input: unknown) {
  const tenant = writeTenant(u, "billing.manage");
  const { period } = parse(Period, input);
  if (period > new Date().toISOString().slice(0, 7)) throw badRequest("Can't invoice a future month");
  return tx(async (c) => {
    const { rows: [t] } = await c.query("SELECT t.plan_id, p.price_cents FROM tenants t JOIN plans p ON p.id = t.plan_id WHERE t.id = $1", [tenant]);
    const { rows: [use] } = await c.query(
      `SELECT coalesce(sum(tokens_in + tokens_out), 0)::bigint AS tokens, coalesce(sum(cost_usd), 0)::float8 AS cost, count(DISTINCT run_id)::int AS runs
       FROM usage_events WHERE tenant_id = $1 AND to_char(created_at, 'YYYY-MM') = $2`,
      [tenant, period],
    );
    const usage = usageCents(use.cost);
    const { rows: [inv] } = await c.query(
      `INSERT INTO invoices (tenant_id, period, plan_id, base_cents, usage_cents, total_cents, tokens, runs) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id, period) DO NOTHING RETURNING id`,
      [tenant, period, t.plan_id, t.price_cents, usage, t.price_cents + usage, use.tokens, use.runs],
    );
    const { rows: [row] } = await c.query("SELECT id, period, plan_id, base_cents, usage_cents, total_cents, tokens, runs, status FROM invoices WHERE tenant_id = $1 AND period = $2", [tenant, period]);
    if (inv) await audit(c, tenant, u.id, "invoice.issue", "invoice", inv.id, null, row);
    return { ...row, replayed: !inv };
  });
}
