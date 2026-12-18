import { z } from "zod";
import { query, tx } from "../db";
import { requirePerm } from "../access";
import { audit } from "../audit";
import { notFound } from "../errors";
import { parse } from "../validate";
import { providerHealth } from "../agents/gateway";
import type { User } from "../user";

export type Alert = { severity: "critical" | "warning" | "info"; kind: string; tenant: string | null; title: string; detail: string; runbook: string };

const RUNBOOK: Record<string, string> = {
  token_spike: "Open the tenant's usage by agent, find the agent whose tokens jumped, check its recent runs for long loops or huge retrieved context. Lower the agent's cost cap or suspend the tenant if it is abuse.",
  runaway: "Loop guard or step cap stopped runs. Open the run trace: the model repeated the same tool call. Tighten the prompt, lower max steps, and add an eval case.",
  provider: "Provider is down or failing. The gateway already falls back to the mock; failed runs show PROVIDER_UNAVAILABLE and can be retried from the run page once the provider recovers.",
  cross_tenant: "A user or key asked for another tenant's knowledge and got 404. Check the actor in the event detail; revoke the key or review the user's access.",
  tool_blocked: "A model proposed a tool outside the agent's allowlist. The call was blocked. Review the prompt or retrieved content that suggested it (possible injection).",
  injection: "Retrieved content or input matched prompt-injection patterns and was withheld or fenced. Remove or fix the flagged document.",
  stuck: "A run holds 'running' with no worker (expired lease). Use Retry on the run page to resume it; tool actions are idempotent per step.",
};

/** Platform-wide health and computed alerts. Platform admins only. */
export async function overview(u: User) {
  requirePerm(u, "ops.manage");
  const [providers, tenants, events, failures, stuck] = await Promise.all([
    providerHealth(),
    query<{ id: string; name: string; status: string; plan_id: string; tokens_1h: number; avg_hourly_7d: number; tokens_24h: number; cost_24h: number; runs_24h: number; failed_24h: number }>(
      `SELECT t.id, t.name, t.status, t.plan_id,
         (SELECT coalesce(sum(tokens_in + tokens_out), 0)::int FROM usage_events e WHERE e.tenant_id = t.id AND e.created_at > now() - interval '1 hour') AS tokens_1h,
         (SELECT coalesce(sum(tokens_in + tokens_out), 0)::float8 / 168 FROM usage_events e WHERE e.tenant_id = t.id AND e.created_at BETWEEN now() - interval '8 days' AND now() - interval '1 hour') AS avg_hourly_7d,
         (SELECT coalesce(sum(tokens_in + tokens_out), 0)::int FROM usage_events e WHERE e.tenant_id = t.id AND e.created_at > now() - interval '24 hours') AS tokens_24h,
         (SELECT coalesce(sum(cost_usd), 0)::float8 FROM usage_events e WHERE e.tenant_id = t.id AND e.created_at > now() - interval '24 hours') AS cost_24h,
         (SELECT count(*)::int FROM runs r WHERE r.tenant_id = t.id AND r.created_at > now() - interval '24 hours') AS runs_24h,
         (SELECT count(*)::int FROM runs r WHERE r.tenant_id = t.id AND r.status = 'failed' AND r.created_at > now() - interval '24 hours') AS failed_24h
       FROM tenants t ORDER BY t.name`,
    ),
    query<{ tenant_id: string | null; kind: string; n: number }>("SELECT tenant_id, kind, count(*)::int AS n FROM security_events WHERE created_at > now() - interval '24 hours' GROUP BY 1, 2"),
    query<{ tenant_id: string; error_code: string; n: number }>("SELECT tenant_id, error_code, count(*)::int AS n FROM runs WHERE status = 'failed' AND created_at > now() - interval '24 hours' GROUP BY 1, 2 ORDER BY 3 DESC"),
    query<{ id: number; tenant_id: string; status: string }>(
      `SELECT id, tenant_id, status FROM runs
       WHERE (status = 'running' AND (locked_until IS NULL OR locked_until < now()) AND created_at < now() - interval '2 minutes')
          OR (status = 'awaiting_approval' AND created_at < now() - interval '24 hours') ORDER BY id`,
    ),
  ]);
  const alerts: Alert[] = [];
  for (const p of providers) {
    if (p.status !== "up") alerts.push({ severity: p.status === "down" ? "critical" : "warning", kind: "provider", tenant: null, title: `Provider ${p.provider} is ${p.status}`, detail: p.forced_outage ? "simulated outage switched on" : !p.configured ? "no API key configured" : `${p.consecutive_failures} failures in a row`, runbook: RUNBOOK.provider });
  }
  for (const t of tenants) {
    if (t.tokens_1h > 2000 && t.tokens_1h > 3 * t.avg_hourly_7d) alerts.push({ severity: "warning", kind: "token_spike", tenant: t.id, title: `Token spike at ${t.name}`, detail: `${t.tokens_1h} tokens in the last hour vs ${Math.round(t.avg_hourly_7d)} per hour on average`, runbook: RUNBOOK.token_spike });
  }
  const sum = (kinds: string[]) => {
    const by: Record<string, number> = {};
    for (const e of events) if (kinds.includes(e.kind)) by[e.tenant_id ?? "platform"] = (by[e.tenant_id ?? "platform"] ?? 0) + e.n;
    return Object.entries(by);
  };
  for (const [t, n] of sum(["loop_guard", "step_cap", "cost_cap"])) alerts.push({ severity: "warning", kind: "runaway", tenant: t, title: `${n} runaway run${n > 1 ? "s" : ""} stopped`, detail: "loop guard, step cap or cost cap tripped in the last 24h", runbook: RUNBOOK.runaway });
  for (const [t, n] of sum(["cross_tenant"])) alerts.push({ severity: "critical", kind: "cross_tenant", tenant: t, title: `${n} cross-tenant access attempt${n > 1 ? "s" : ""} blocked`, detail: "requests for another tenant's knowledge were refused", runbook: RUNBOOK.cross_tenant });
  for (const [t, n] of sum(["tool_blocked"])) alerts.push({ severity: "warning", kind: "tool_blocked", tenant: t, title: `${n} unauthorized tool call${n > 1 ? "s" : ""} blocked`, detail: "the model proposed tools outside the allowlist", runbook: RUNBOOK.tool_blocked });
  for (const [t, n] of sum(["prompt_injection"])) alerts.push({ severity: "info", kind: "injection", tenant: t, title: `${n} prompt-injection detection${n > 1 ? "s" : ""}`, detail: "flagged input or retrieved passages", runbook: RUNBOOK.injection });
  if (stuck.length) alerts.push({ severity: "warning", kind: "stuck", tenant: null, title: `${stuck.length} stuck run${stuck.length > 1 ? "s" : ""}`, detail: stuck.map((r) => `#${r.id} (${r.tenant_id}, ${r.status})`).join(", "), runbook: RUNBOOK.stuck });
  const order = { critical: 0, warning: 1, info: 2 };
  alerts.sort((a, b) => order[a.severity] - order[b.severity]);
  const recent = await query("SELECT id, tenant_id, run_id, kind, detail, created_at FROM security_events ORDER BY id DESC LIMIT 30");
  return { providers, tenants, alerts, failures, stuck, recent };
}

const TenantStatus = z.object({ status: z.enum(["active", "suspended"]) });

/** Kill switch: a suspended tenant can't start runs, and running ones stop at their next step. */
export async function setTenantStatus(u: User, tenantId: string, input: unknown) {
  requirePerm(u, "ops.manage");
  const v = parse(TenantStatus, input);
  return tx(async (c) => {
    const { rows: [t] } = await c.query("SELECT status FROM tenants WHERE id = $1 FOR UPDATE", [tenantId]);
    if (!t) throw notFound("Tenant not found");
    await c.query("UPDATE tenants SET status = $2 WHERE id = $1", [tenantId, v.status]);
    await audit(c, tenantId, u.id, v.status === "suspended" ? "tenant.suspend" : "tenant.reactivate", "tenant", tenantId, { status: t.status }, { status: v.status });
    return { id: tenantId, status: v.status };
  });
}
