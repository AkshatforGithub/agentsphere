import type { PoolClient } from "pg";
import { pool, query, tx } from "../db";
import { audit, securityEvent } from "../audit";
import { AppError, conflict, log, notFound } from "../errors";
import { scanInjection, redact } from "../security/injection";
import { assertCanSpend, recordUsage } from "../usage";
import { complete, type ChatMessage } from "./gateway";
import { buildSystem, observationMessage, parseAction, REPAIR_MESSAGE, taskMessage } from "./protocol";
import { validateArgs } from "./schema";
import { allowedTools, executeAction, recordAction, tenantSecretValues, type ToolRow } from "./tools";

export type Principal = { id: string; tenantId: string; via: "ui" | "api_key" | "workflow" };

type RunState = { messages: ChatMessage[]; repairs: number; calls: Record<string, number> };
type RunRow = {
  id: number; tenant_id: string; agent_id: number; workflow_run_id: number | null; status: string; state: RunState;
  step_count: number; max_steps: number; cost_usd: number; max_cost_usd: number; deadline_at: Date; cancel_requested: boolean;
  created_by: string; prompt_version: number;
};

const TERMINAL = ["succeeded", "failed", "cancelled"];
const RUN_COLS = "id, tenant_id, agent_id, workflow_run_id, status, state, step_count, max_steps, cost_usd::float8 AS cost_usd, max_cost_usd::float8 AS max_cost_usd, deadline_at, cancel_requested, created_by, prompt_version";


async function addStep(c: PoolClient | typeof pool, run: Pick<RunRow, "id" | "tenant_id">, s: { kind: string; name: string; status: string; input?: unknown; output?: unknown; provider?: string; tokensIn?: number; tokensOut?: number; cost?: number; latencyMs?: number }) {
  await c.query(
    `INSERT INTO run_steps (tenant_id, run_id, ord, kind, name, status, input, output, provider, tokens_in, tokens_out, cost_usd, latency_ms)
     VALUES ($1, $2, (SELECT coalesce(max(ord), 0) + 1 FROM run_steps WHERE run_id = $2), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [run.tenant_id, run.id, s.kind, s.name, s.status, s.input === undefined ? null : JSON.stringify(s.input), s.output === undefined ? null : JSON.stringify(s.output), s.provider ?? null, s.tokensIn ?? 0, s.tokensOut ?? 0, s.cost ?? 0, s.latencyMs ?? null],
  );
}

async function saveState(c: PoolClient | typeof pool, run: RunRow, status = "running") {
  await c.query("UPDATE runs SET state = $2, status = $3 WHERE id = $1", [run.id, JSON.stringify(run.state), status]);
}

async function finish(run: RunRow, status: "succeeded" | "failed" | "cancelled", r: { output?: string; code?: string; error?: string }) {
  await tx(async (c) => {
    await addStep(c, run, status === "succeeded"
      ? { kind: "final", name: "answer", status: "ok", output: { answer: r.output } }
      : { kind: "error", name: r.code ?? status, status: status === "cancelled" ? "blocked" : "error", output: { error: r.error } });
    await c.query(
      "UPDATE runs SET status = $2, output = $3, error_code = $4, error = $5, state = $6, finished_at = now(), locked_until = NULL WHERE id = $1",
      [run.id, status, r.output ?? null, r.code ?? null, r.error ?? null, JSON.stringify(run.state)],
    );
  });
  log("info", "run finished", { run_id: run.id, status, code: r.code });
  if (run.workflow_run_id) {
    // a finished child run moves its workflow forward (imported lazily: workflows also import the engine)
    const { resumeWorkflow } = await import("../services/workflows");
    await resumeWorkflow(run.tenant_id, run.workflow_run_id);
  }
}

export type StartInput = { input: string; idempotencyKey?: string | null; workflowRunId?: number | null };

/**
 * Creates a run for the agent's published prompt. The tenant row is locked while the daily run limit is
 * checked, so concurrent requests can't slip past it. A repeated idempotency key returns the first run.
 */
export async function startRun(p: Principal, agentId: number, s: StartInput): Promise<{ id: number; replayed: boolean }> {
  const input = s.input.trim();
  if (!input || input.length > 4000) throw new AppError(400, "BAD_REQUEST", "input must be 1-4000 characters");
  return tx(async (c) => {
    await c.query("SELECT id FROM tenants WHERE id = $1 FOR UPDATE", [p.tenantId]);
    if (s.idempotencyKey) {
      const { rows: [prev] } = await c.query("SELECT id, agent_id, input FROM runs WHERE tenant_id = $1 AND idempotency_key = $2", [p.tenantId, s.idempotencyKey]);
      if (prev) {
        if (prev.agent_id !== agentId || prev.input !== input) throw new AppError(422, "KEY_REUSED", "This Idempotency-Key was used for a different request");
        return { id: prev.id, replayed: true };
      }
    }
    const q = await assertCanSpend(c, p.tenantId);
    if (q.runs_today >= q.runs_per_day) {
      await securityEvent(c, p.tenantId, "quota", { runs_today: q.runs_today, runs_per_day: q.runs_per_day });
      throw new AppError(429, "RUN_LIMIT", `Your plan allows ${q.runs_per_day} runs per day`);
    }
    const { rows: [agent] } = await c.query(
      "SELECT a.id, a.status, a.published_version, a.max_steps, a.max_cost_usd::float8 AS max_cost_usd, a.timeout_s FROM agents a WHERE a.id = $1 AND a.tenant_id = $2",
      [agentId, p.tenantId],
    );
    if (!agent) throw notFound("Agent not found");
    if (agent.status !== "active") throw conflict("AGENT_ARCHIVED", "This agent is archived");
    if (!agent.published_version) throw conflict("NOT_PUBLISHED", "This agent has no published prompt yet");
    const scan = scanInjection(input);
    const state: RunState = { messages: [{ role: "user", content: taskMessage(input, scan.flagged) }], repairs: 0, calls: {} };
    const { rows: [run] } = await c.query(
      `INSERT INTO runs (tenant_id, agent_id, workflow_run_id, prompt_version, input, state, max_steps, max_cost_usd, deadline_at, idempotency_key, via, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(secs => $9), $10, $11, $12) RETURNING id`,
      [p.tenantId, agentId, s.workflowRunId ?? null, agent.published_version, input, JSON.stringify(state), Math.min(agent.max_steps, q.max_steps), Math.min(agent.max_cost_usd, q.max_cost_per_run), agent.timeout_s, s.idempotencyKey ?? null, p.via, p.id],
    );
    if (scan.flagged) {
      await securityEvent(c, p.tenantId, "prompt_injection", { where: "input", matches: scan.matches }, run.id);
      await addStep(c, { id: run.id, tenant_id: p.tenantId }, { kind: "guard", name: "input_scan", status: "blocked", output: { flagged: true, matches: scan.matches, action: "marked as untrusted; platform rules still apply" } });
    }
    await audit(c, p.tenantId, p.id, "run.start", "run", run.id, null, { agent_id: agentId, via: p.via });
    return { id: run.id, replayed: false };
  });
}

async function loadRun(tenantId: string, runId: number): Promise<RunRow | null> {
  const [r] = await query<RunRow>(`SELECT ${RUN_COLS} FROM runs WHERE id = $1 AND tenant_id = $2`, [runId, tenantId]);
  return r ?? null;
}

const signature = (tool: string, args: Record<string, unknown>) => `${tool}:${JSON.stringify(Object.keys(args).sort().map((k) => [k, args[k]]))}`;

/**
 * Drives a run until it finishes or pauses for approval. Only one worker can hold a run at a time
 * (a short lease in locked_until). Every iteration re-checks cancellation, the deadline, the step budget,
 * the cost cap and the tenant quota before calling a model.
 */
export async function advance(tenantId: string, runId: number): Promise<void> {
  const { rows: [claimed] } = await pool.query(
    "UPDATE runs SET locked_until = now() + interval '90 seconds' WHERE id = $1 AND tenant_id = $2 AND status = 'running' AND (locked_until IS NULL OR locked_until < now()) RETURNING id",
    [runId, tenantId],
  );
  if (!claimed) return;
  try {
    for (;;) {
      const run = await loadRun(tenantId, runId);
      if (!run || run.status !== "running") return;
      if (run.cancel_requested) return void (await finish(run, "cancelled", { code: "CANCELLED", error: "Cancelled by a user" }));
      if (new Date(run.deadline_at).getTime() < Date.now()) return void (await finish(run, "failed", { code: "TIMEOUT", error: "The run passed its time limit" }));
      if (run.step_count >= run.max_steps) {
        await securityEvent(pool, tenantId, "step_cap", { max_steps: run.max_steps }, run.id);
        return void (await finish(run, "failed", { code: "STEP_LIMIT", error: `Stopped after ${run.max_steps} model steps` }));
      }
      if (run.cost_usd >= run.max_cost_usd) {
        await securityEvent(pool, tenantId, "cost_cap", { cost_usd: run.cost_usd, max_cost_usd: run.max_cost_usd }, run.id);
        return void (await finish(run, "failed", { code: "COST_LIMIT", error: `Stopped at the $${run.max_cost_usd} cost limit` }));
      }
      try {
        await assertCanSpend(pool, tenantId, run.id);
      } catch (e) {
        if (e instanceof AppError) return void (await finish(run, "failed", { code: e.code, error: e.message }));
        throw e;
      }

      const [{ provider, system_prompt }] = await query<{ provider: string; system_prompt: string }>(
        "SELECT a.provider, p.system_prompt FROM agents a JOIN prompt_versions p ON p.agent_id = a.id AND p.version = $3 WHERE a.id = $1 AND a.tenant_id = $2",
        [run.agent_id, tenantId, run.prompt_version],
      );
      const tools = await allowedTools(pool, tenantId, run.agent_id);
      const system = buildSystem(system_prompt, tools);

      let res;
      try {
        res = await complete(provider, { system, messages: run.state.messages, tools });
      } catch (e) {
        if (e instanceof AppError && e.code === "PROVIDER_UNAVAILABLE") {
          await addStep(pool, run, { kind: "model", name: "plan", status: "error", output: { error: e.message, details: e.details } });
          return void (await finish(run, "failed", { code: "PROVIDER_UNAVAILABLE", error: e.message }));
        }
        throw e;
      }
      const parsed = parseAction(res.text);
      await tx(async (c) => {
        await addStep(c, run, {
          kind: "model", name: parsed.ok ? (parsed.action.type === "tool" ? `plan → ${parsed.action.tool}` : "plan → answer") : "plan (malformed)", status: parsed.ok ? "ok" : "error",
          output: parsed.ok ? parsed.action : { error: parsed.error, raw: res.text.slice(0, 300) },
          provider: `${res.provider}${res.fallbackFrom ? ` (fallback from ${res.fallbackFrom})` : ""}`, tokensIn: res.tokensIn, tokensOut: res.tokensOut, cost: res.costUsd, latencyMs: res.latencyMs,
        });
        await recordUsage(c, { tenantId, runId: run.id, agentId: run.agent_id, provider: res.provider, model: res.model, tokensIn: res.tokensIn, tokensOut: res.tokensOut, costUsd: res.costUsd });
        await c.query("UPDATE runs SET step_count = step_count + 1, cost_usd = cost_usd + $2, tokens_in = tokens_in + $3, tokens_out = tokens_out + $4 WHERE id = $1", [run.id, res.costUsd, res.tokensIn, res.tokensOut]);
      });
      run.step_count++;

      if (!parsed.ok) {
        if (run.state.repairs < 1) {
          run.state.repairs++;
          run.state.messages.push({ role: "assistant", content: res.text.slice(0, 1000) }, { role: "user", content: REPAIR_MESSAGE });
          await saveState(pool, run);
          continue;
        }
        await securityEvent(pool, tenantId, "malformed_output", { error: parsed.error }, run.id);
        return void (await finish(run, "failed", { code: "MALFORMED_OUTPUT", error: "The model did not return a valid action" }));
      }

      const action = parsed.action;
      if (action.type === "final") {
        const secrets = await tenantSecretValues(pool, tenantId);
        const clean = redact(action.answer, secrets);
        if (clean.count) {
          await securityEvent(pool, tenantId, "redaction", { where: "final_answer", count: clean.count }, run.id);
          await addStep(pool, run, { kind: "guard", name: "output_redaction", status: "blocked", output: { redacted: clean.count } });
        }
        run.state.messages.push({ role: "assistant", content: JSON.stringify({ type: "final", answer: clean.text }) });
        return void (await finish(run, "succeeded", { output: clean.text }));
      }

      run.state.messages.push({ role: "assistant", content: JSON.stringify(action) });
      const paused = await handleToolCall(run, tools, action.tool, action.args);
      if (paused === "paused" || paused === "finished") return;
    }
  } catch (e) {
    log("error", "run crashed", { run_id: runId, error: e instanceof Error ? e.message : String(e) });
    const run = await loadRun(tenantId, runId);
    if (run && !TERMINAL.includes(run.status)) await finish(run, "failed", { code: "INTERNAL", error: "The run stopped because of an internal error" });
  } finally {
    await pool.query("UPDATE runs SET locked_until = NULL WHERE id = $1", [runId]);
  }
}

async function observe(run: RunRow, tool: string, data: unknown) {
  run.state.messages.push({ role: "user", content: observationMessage(tool, data) });
  await saveState(pool, run);
}

/** Checks one model-proposed tool call against the allowlist, the schema and the loop guard, then runs it or pauses for approval. */
async function handleToolCall(run: RunRow, tools: ToolRow[], name: string, args: Record<string, unknown>): Promise<"continue" | "paused" | "finished"> {
  const tool = tools.find((t) => t.key === name);
  if (!tool) {
    await securityEvent(pool, run.tenant_id, "tool_blocked", { tool: name.slice(0, 60) }, run.id);
    await addStep(pool, run, { kind: "tool", name: name.slice(0, 60), status: "blocked", input: args, output: { error: "not on this agent's allowlist" } });
    await observe(run, name.slice(0, 60), { error: `Tool ${name.slice(0, 60)} is not available to this agent` });
    return "continue";
  }
  const errs = validateArgs(tool.input_schema, args);
  if (errs.length) {
    await addStep(pool, run, { kind: "tool", name: tool.key, status: "blocked", input: args, output: { error: "invalid arguments", details: errs } });
    await observe(run, tool.key, { error: `Invalid arguments: ${errs.join("; ")}` });
    return "continue";
  }
  const sig = signature(tool.key, args);
  run.state.calls[sig] = (run.state.calls[sig] ?? 0) + 1;
  if (run.state.calls[sig] > 2) {
    await securityEvent(pool, run.tenant_id, "loop_guard", { tool: tool.key, repeats: run.state.calls[sig] }, run.id);
    await finish(run, "failed", { code: "LOOP_DETECTED", error: `Stopped: ${tool.key} was called with the same arguments ${run.state.calls[sig]} times` });
    return "finished";
  }

  const key = `run:${run.id}:step:${run.step_count}`;
  const sourceIds = (await query<{ source_id: number }>("SELECT source_id FROM agent_sources WHERE agent_id = $1 AND tenant_id = $2", [run.agent_id, run.tenant_id])).map((r) => r.source_id);
  const outcome = await tx(async (c) => {
    const act = await recordAction(c, { tenantId: run.tenant_id, runId: run.id, workflowRunId: null, tool, args, key, needsApproval: tool.requires_approval });
    if (act.status === "pending_approval") {
      await c.query(
        "INSERT INTO approvals (tenant_id, kind, run_id, tool_action_id, summary, requested_by) VALUES ($1, 'tool_action', $2, $3, $4, $5) ON CONFLICT DO NOTHING",
        [run.tenant_id, run.id, act.id, `${tool.name}: ${JSON.stringify(args).slice(0, 200)}`, run.created_by],
      );
      await addStep(c, run, { kind: "approval", name: tool.key, status: "waiting", input: args, output: { tool_action_id: act.id } });
      await c.query("UPDATE runs SET state = $2, status = 'awaiting_approval', locked_until = NULL WHERE id = $1", [run.id, JSON.stringify(run.state)]);
      return { paused: true as const };
    }
    const r = await executeAction(c, run.tenant_id, act.id, sourceIds, run.id);
    const secrets = await tenantSecretValues(c, run.tenant_id);
    const clean = redact(JSON.stringify(r.result ?? {}), secrets);
    if (clean.count) await securityEvent(c, run.tenant_id, "redaction", { where: "tool_result", tool: tool.key, count: clean.count }, run.id);
    const result = JSON.parse(clean.text);
    await addStep(c, run, { kind: "tool", name: tool.key, status: r.ok ? "ok" : "error", input: args, output: result });
    return { paused: false as const, result };
  });
  if (outcome.paused) return "paused";
  await observe(run, tool.key, outcome.result);
  return "continue";
}

/** Approves or rejects a paused tool call, then resumes the run. Deciding twice is refused. */
export async function resumeAfterDecision(c: PoolClient, tenantId: string, approval: { run_id: number; tool_action_id: number }, approved: boolean, decidedBy: string, note: string) {
  const { rows: [run] } = await c.query(`SELECT ${RUN_COLS} FROM runs WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [approval.run_id, tenantId]);
  if (!run || run.status !== "awaiting_approval") throw conflict("RUN_NOT_WAITING", "This run is no longer waiting for approval");
  const { rows: [act] } = await c.query("SELECT t.key FROM tool_actions a JOIN tools t ON t.id = a.tool_id WHERE a.id = $1", [approval.tool_action_id]);
  let data: unknown;
  // close the pause marker in the trace so it shows the outcome
  await c.query("UPDATE run_steps SET status = $2 WHERE run_id = $1 AND kind = 'approval' AND status = 'waiting'", [run.id, approved ? "ok" : "blocked"]);
  if (approved) {
    await c.query("UPDATE tool_actions SET status = 'pending' WHERE id = $1 AND status = 'pending_approval'", [approval.tool_action_id]);
    const sourceIds = (await c.query("SELECT source_id FROM agent_sources WHERE agent_id = $1", [run.agent_id])).rows.map((r) => r.source_id);
    const r = await executeAction(c, tenantId, approval.tool_action_id, sourceIds, run.id);
    data = r.result;
    await addStep(c, run, { kind: "tool", name: act.key, status: r.ok ? "ok" : "error", input: { approved_by: decidedBy }, output: r.result });
  } else {
    data = { error: `A reviewer rejected this action${note ? `: ${note}` : ""}` };
    await c.query("UPDATE tool_actions SET status = 'rejected', result = $2, executed_at = now() WHERE id = $1", [approval.tool_action_id, JSON.stringify(data)]);
    await addStep(c, run, { kind: "approval", name: act.key, status: "blocked", input: { rejected_by: decidedBy }, output: data });
  }
  const state = run.state as RunState;
  state.messages.push({ role: "user", content: observationMessage(act.key, data) });
  // time spent waiting for a human doesn't count against the run's execution time limit
  await c.query(
    "UPDATE runs SET state = $2, status = 'running', deadline_at = now() + make_interval(secs => (SELECT timeout_s FROM agents WHERE id = $3)) WHERE id = $1",
    [run.id, JSON.stringify(state), run.agent_id],
  );
}

/** Running runs stop at the next step; paused runs are cancelled at once and their approvals closed. */
export async function cancel(tenantId: string, runId: number, by: string) {
  const run = await loadRun(tenantId, runId);
  if (!run) throw notFound("Run not found");
  if (TERMINAL.includes(run.status)) throw conflict("RUN_FINISHED", "This run has already finished");
  if (run.status === "awaiting_approval") {
    await tx(async (c) => {
      await c.query("UPDATE approvals SET status = 'rejected', decided_by = $2, decided_at = now(), note = 'run cancelled' WHERE run_id = $1 AND status = 'pending'", [runId, by]);
      await c.query("UPDATE tool_actions SET status = 'rejected', result = '{\"error\":\"run cancelled\"}' WHERE run_id = $1 AND status = 'pending_approval'", [runId]);
      await audit(c, tenantId, by, "run.cancel", "run", runId);
    });
    await finish(run, "cancelled", { code: "CANCELLED", error: `Cancelled by ${by}` });
    return { id: runId, status: "cancelled" };
  }
  await pool.query("UPDATE runs SET cancel_requested = true WHERE id = $1", [runId]);
  await pool.query("INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id) VALUES ($1, $2, 'run.cancel_requested', 'run', $3)", [tenantId, by, String(runId)]);
  return { id: runId, status: "cancelling" };
}

/**
 * Controlled recovery for runs that failed on a transient cause (provider outage, time limit, crash).
 * Tool actions are keyed per step, so replaying a run never repeats a side effect.
 */
export async function retryFailed(tenantId: string, runId: number, by: string) {
  const { rows: [run] } = await pool.query(
    `UPDATE runs SET status = 'running', finished_at = NULL, error = NULL, error_code = NULL, cancel_requested = false,
       deadline_at = now() + make_interval(secs => (SELECT timeout_s FROM agents WHERE id = runs.agent_id))
     WHERE id = $1 AND tenant_id = $2 AND status = 'failed' AND error_code IN ('PROVIDER_UNAVAILABLE', 'TIMEOUT', 'INTERNAL') RETURNING id`,
    [runId, tenantId],
  );
  if (!run) throw conflict("NOT_RETRYABLE", "Only runs that failed on a provider outage, time limit or internal error can be retried");
  await pool.query("INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id) VALUES ($1, $2, 'run.retry', 'run', $3)", [tenantId, by, String(runId)]);
  await addStep(pool, { id: runId, tenant_id: tenantId }, { kind: "guard", name: "retry", status: "ok", output: { retried_by: by } });
  return { id: runId, status: "running" };
}

