import { z } from "zod";
import { query, tx } from "../db";
import { readTenant, requirePerm, writeTenant } from "../access";
import { audit } from "../audit";
import { conflict, forbidden, notFound } from "../errors";
import { paged, parse, type Page } from "../validate";
import * as engine from "../agents/engine";
import type { User } from "../user";

const StartRun = z.object({ agent_id: z.number().int().positive(), input: z.string().trim().min(1).max(4000) });

export async function startRun(u: User, input: unknown, idempotencyKey: string | null) {
  const tenant = writeTenant(u, "runs.create");
  const v = parse(StartRun, input);
  return engine.startRun({ id: u.id, tenantId: tenant, via: "ui" }, v.agent_id, { input: v.input, idempotencyKey });
}

export async function listRuns(u: User, url: URL, p: Page) {
  const tenant = readTenant(u, url);
  const params: unknown[] = [tenant];
  let w = "r.tenant_id = $1";
  const status = url.searchParams.get("status");
  const agent = Number(url.searchParams.get("agent"));
  if (status) { params.push(status); w += ` AND r.status = $${params.length}`; }
  if (agent) { params.push(agent); w += ` AND r.agent_id = $${params.length}`; }
  const [{ n }] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM runs r WHERE ${w}`, params);
  const rows = await query(
    `SELECT r.id, r.agent_id, a.name AS agent, r.prompt_version, left(r.input, 140) AS input, r.status, r.step_count, r.max_steps,
       r.cost_usd::float8 AS cost_usd, r.tokens_in + r.tokens_out AS tokens, r.error_code, r.via, r.created_by, r.created_at, r.finished_at, r.workflow_run_id
     FROM runs r JOIN agents a ON a.id = r.agent_id WHERE ${w} ORDER BY r.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
    params,
  );
  return paged(rows, n, p);
}

export async function getRun(u: User, url: URL, id: number) {
  const tenant = readTenant(u, url);
  const [run] = await query<{ id: number; status: string; output: string | null; step_count: number; cost_usd: number; max_cost_usd: number; error_code: string | null; [k: string]: unknown }>(
    `SELECT r.id, r.agent_id, a.name AS agent, a.provider, r.prompt_version, r.input, r.status, r.step_count, r.max_steps, r.cost_usd::float8 AS cost_usd,
       r.max_cost_usd::float8 AS max_cost_usd, r.tokens_in, r.tokens_out, r.output, r.error_code, r.error, r.via, r.created_by, r.created_at, r.finished_at,
       r.deadline_at, r.cancel_requested, r.workflow_run_id
     FROM runs r JOIN agents a ON a.id = r.agent_id WHERE r.id = $1 AND r.tenant_id = $2`,
    [id, tenant],
  );
  if (!run) throw notFound("Run not found");
  const [steps, approvals] = await Promise.all([
    query("SELECT ord, kind, name, status, input, output, provider, tokens_in, tokens_out, cost_usd::float8 AS cost_usd, latency_ms, created_at FROM run_steps WHERE run_id = $1 AND tenant_id = $2 ORDER BY ord", [id, tenant]),
    query("SELECT id, summary, status, requested_by, decided_by, decided_at, note, created_at FROM approvals WHERE run_id = $1 AND tenant_id = $2 ORDER BY id", [id, tenant]),
  ]);
  return { ...run, steps, approvals };
}

/** Steps after `afterOrd`, for the live trace stream. */
export async function runProgress(u: User, url: URL, id: number, afterOrd: number) {
  const tenant = readTenant(u, url);
  const [run] = await query<{ status: string; output: string | null; error: string | null; step_count: number; cost_usd: number }>(
    "SELECT status, output, error, error_code, step_count, cost_usd::float8 AS cost_usd, tokens_in + tokens_out AS tokens FROM runs WHERE id = $1 AND tenant_id = $2",
    [id, tenant],
  );
  if (!run) throw notFound("Run not found");
  const steps = await query("SELECT ord, kind, name, status, input, output, provider, tokens_in, tokens_out, cost_usd::float8 AS cost_usd, latency_ms, created_at FROM run_steps WHERE run_id = $1 AND tenant_id = $2 AND ord > $3 ORDER BY ord", [id, tenant, afterOrd]);
  return { run, steps };
}

export async function cancelRun(u: User, id: number) {
  const tenant = writeTenant(u, "runs.cancel");
  return engine.cancel(tenant, id, u.id);
}

export async function listApprovals(u: User, url: URL) {
  const tenant = readTenant(u, url);
  const status = url.searchParams.get("status") ?? "pending";
  return query(
    `SELECT ap.id, ap.kind, ap.summary, ap.status, ap.requested_by, ap.decided_by, ap.decided_at, ap.note, ap.created_at, ap.run_id, ap.workflow_run_id,
       ta.args, t.key AS tool, t.name AS tool_name, a.name AS agent, r.input AS run_input
     FROM approvals ap
     LEFT JOIN tool_actions ta ON ta.id = ap.tool_action_id
     LEFT JOIN tools t ON t.id = ta.tool_id
     LEFT JOIN runs r ON r.id = ap.run_id
     LEFT JOIN agents a ON a.id = r.agent_id
     WHERE ap.tenant_id = $1 AND ($2 = 'all' OR ap.status = $2) ORDER BY ap.id DESC LIMIT 100`,
    [tenant, status],
  );
}

const Decide = z.object({ decision: z.enum(["approve", "reject"]), note: z.string().trim().max(300).default("") });

export type Decided = { id: number; status: string; run_id: number | null; workflow_run_id: number | null; kind: string };

/**
 * Four-eyes approval: the person who started the run can't approve its actions. The status flip is a
 * conditional update, so two reviewers clicking at once results in exactly one decision.
 */
export async function decide(u: User, approvalId: number, input: unknown): Promise<Decided> {
  const tenant = writeTenant(u, "approvals.decide");
  const v = parse(Decide, input);
  const approved = v.decision === "approve";
  return tx(async (c) => {
    const { rows: [ap] } = await c.query("SELECT id, kind, status, requested_by, run_id, workflow_run_id, tool_action_id FROM approvals WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [approvalId, tenant]);
    if (!ap) throw notFound("Approval not found");
    if (ap.status !== "pending") throw conflict("ALREADY_DECIDED", `This request was already ${ap.status}`);
    if (ap.requested_by === u.id) throw forbidden("You can't approve an action from your own run");
    await c.query("UPDATE approvals SET status = $2, decided_by = $3, decided_at = now(), note = $4 WHERE id = $1 AND status = 'pending'", [approvalId, approved ? "approved" : "rejected", u.id, v.note]);
    if (ap.kind === "tool_action") await engine.resumeAfterDecision(c, tenant, ap, approved, u.id, v.note);
    else if (ap.kind === "workflow_step") await c.query("UPDATE workflow_runs SET status = $2, current_step = current_step + $3, error = $4, finished_at = CASE WHEN $2 = 'failed' THEN now() END WHERE id = $1", [ap.workflow_run_id, approved ? "running" : "failed", approved ? 1 : 0, approved ? null : `Rejected by ${u.id}${v.note ? `: ${v.note}` : ""}`]);
    await audit(c, tenant, u.id, approved ? "approval.approve" : "approval.reject", "approval", approvalId, null, { note: v.note });
    return { id: approvalId, status: approved ? "approved" : "rejected", run_id: ap.run_id, workflow_run_id: ap.workflow_run_id, kind: ap.kind };
  });
}

/** After a decision commits, move the run (or workflow) forward. */
export async function continueAfter(tenant: string, d: Decided) {
  if (d.kind === "tool_action" && d.run_id) await engine.advance(tenant, d.run_id);
  if (d.kind === "workflow_step" && d.workflow_run_id) {
    const { resumeWorkflow } = await import("./workflows");
    await resumeWorkflow(tenant, d.workflow_run_id);
  }
}

export async function retryRun(u: User, id: number, url: URL) {
  requirePerm(u, "view");
  const tenant = u.role === "admin" ? readTenant(u, url, "ops.manage") : writeTenant(u, "runs.cancel");
  const [run] = await query<{ status: string; stale: boolean }>("SELECT status, (locked_until IS NULL OR locked_until < now()) AS stale FROM runs WHERE id = $1 AND tenant_id = $2", [id, tenant]);
  if (!run) throw notFound("Run not found");
  // a run left 'running' by a stopped worker (expired lease) is simply resumed
  if (run.status === "running" && run.stale) return { id, status: "running", tenant };
  return { ...(await engine.retryFailed(tenant, id, u.id)), tenant };
}
