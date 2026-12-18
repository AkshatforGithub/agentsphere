import { z } from "zod";
import { pool, query, tx } from "../db";
import { readTenant, writeTenant } from "../access";
import { audit } from "../audit";
import { badRequest, conflict, notFound } from "../errors";
import { pgCode, UNIQUE } from "../pg-errors";
import { parse } from "../validate";
import { validateArgs, type Schema } from "../agents/schema";
import { executeAction, recordAction, toolById } from "../agents/tools";
import * as engine from "../agents/engine";
import type { User } from "../user";

const Step = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent"), agent_id: z.number().int().positive(), label: z.string().trim().max(80).default(""), input_template: z.string().max(2000).default("{{prev}}") }),
  z.object({ kind: z.literal("approval"), label: z.string().trim().min(2).max(80) }),
  z.object({ kind: z.literal("tool"), tool_id: z.number().int().positive(), label: z.string().trim().max(80).default(""), args: z.record(z.string(), z.string().max(2000)) }),
]);
const CreateWorkflow = z.object({ name: z.string().trim().min(2).max(60), description: z.string().trim().max(300).default(""), steps: z.array(Step).min(1).max(8) });

type Ctx = { outputs: { step: number; kind: string; output: string }[]; runs: Record<string, number> };

const fill = (tpl: string, input: string, prev: string) => tpl.replaceAll("{{input}}", input).replaceAll("{{prev}}", prev || input);

export async function listWorkflows(u: User, url: URL) {
  const tenant = readTenant(u, url);
  const wfs = await query<{ id: number; name: string; [k: string]: unknown }>("SELECT id, name, description, created_by, created_at FROM workflows WHERE tenant_id = $1 ORDER BY id", [tenant]);
  const steps = await query<{ workflow_id: number }>(
    `SELECT s.workflow_id, s.ord, s.kind, s.agent_id, s.tool_id, s.config, a.name AS agent, t.key AS tool
     FROM workflow_steps s LEFT JOIN agents a ON a.id = s.agent_id LEFT JOIN tools t ON t.id = s.tool_id WHERE s.tenant_id = $1 ORDER BY s.workflow_id, s.ord`,
    [tenant],
  );
  const runs = await query<{ workflow_id: number }>(
    "SELECT id, workflow_id, status, current_step, left(input, 120) AS input, context, error, created_by, created_at, finished_at FROM workflow_runs WHERE tenant_id = $1 ORDER BY id DESC LIMIT 50",
    [tenant],
  );
  return wfs.map((w) => ({ ...w, steps: steps.filter((s) => s.workflow_id === w.id), runs: runs.filter((r) => r.workflow_id === w.id) }));
}

/**
 * Validates the whole definition up front: agents must be published, tools must belong to the tenant,
 * tool arguments must fit the tool schema, and a tool that needs approval must follow an approval step.
 */
export async function createWorkflow(u: User, input: unknown) {
  const tenant = writeTenant(u, "workflows.edit");
  const v = parse(CreateWorkflow, input);
  try {
    return await tx(async (c) => {
      for (const [i, s] of v.steps.entries()) {
        if (s.kind === "agent") {
          const { rows: [a] } = await c.query("SELECT published_version FROM agents WHERE id = $1 AND tenant_id = $2", [s.agent_id, tenant]);
          if (!a) throw notFound(`Step ${i + 1}: agent not found`);
          if (!a.published_version) throw badRequest(`Step ${i + 1}: the agent has no published prompt`);
        }
        if (s.kind === "tool") {
          const tool = await toolById(c, tenant, s.tool_id);
          if (!tool) throw notFound(`Step ${i + 1}: tool not found`);
          const errs = validateArgs(tool.input_schema as Schema, Object.fromEntries(Object.entries(s.args).map(([k, x]) => [k, fill(x, "sample", "sample")])));
          if (errs.length) throw badRequest(`Step ${i + 1}: ${errs[0]}`);
          if (tool.requires_approval && v.steps[i - 1]?.kind !== "approval") throw badRequest(`Step ${i + 1}: ${tool.key} needs an approval step right before it`);
        }
      }
      const { rows: [w] } = await c.query("INSERT INTO workflows (tenant_id, name, description, created_by) VALUES ($1, $2, $3, $4) RETURNING id", [tenant, v.name, v.description, u.id]);
      for (const [i, s] of v.steps.entries()) {
        const config = s.kind === "agent" ? { label: s.label, input_template: s.input_template } : s.kind === "tool" ? { label: s.label, args: s.args } : { label: s.label };
        await c.query(
          "INSERT INTO workflow_steps (tenant_id, workflow_id, ord, kind, agent_id, tool_id, config) VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [tenant, w.id, i, s.kind, s.kind === "agent" ? s.agent_id : null, s.kind === "tool" ? s.tool_id : null, JSON.stringify(config)],
        );
      }
      await audit(c, tenant, u.id, "workflow.create", "workflow", w.id, null, v);
      return { id: w.id, name: v.name, steps: v.steps.length };
    });
  } catch (e) {
    if (pgCode(e) === UNIQUE) throw conflict("DUPLICATE", "A workflow with this name already exists");
    throw e;
  }
}

const StartWorkflow = z.object({ input: z.string().trim().min(1).max(4000) });

export async function startWorkflow(u: User, workflowId: number, input: unknown) {
  const tenant = writeTenant(u, "workflows.run");
  const v = parse(StartWorkflow, input);
  const id = await tx(async (c) => {
    const { rows: [w] } = await c.query("SELECT id FROM workflows WHERE id = $1 AND tenant_id = $2", [workflowId, tenant]);
    if (!w) throw notFound("Workflow not found");
    const { rows: [wr] } = await c.query("INSERT INTO workflow_runs (tenant_id, workflow_id, input, context, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id", [tenant, workflowId, v.input, JSON.stringify({ outputs: [], runs: {} }), u.id]);
    await audit(c, tenant, u.id, "workflow.start", "workflow_run", wr.id, null, { workflow_id: workflowId });
    return wr.id as number;
  });
  return { id, tenant };
}

type WrRow = { id: number; workflow_id: number; status: string; current_step: number; input: string; context: Ctx; created_by: string };
type StepRow = { ord: number; kind: string; agent_id: number | null; tool_id: number | null; config: { label?: string; input_template?: string; args?: Record<string, string> } };

async function load(tenant: string, id: number) {
  const [wr] = await query<WrRow>("SELECT id, workflow_id, status, current_step, input, context, created_by FROM workflow_runs WHERE id = $1 AND tenant_id = $2", [id, tenant]);
  if (!wr) return null;
  const steps = await query<StepRow>("SELECT ord, kind, agent_id, tool_id, config FROM workflow_steps WHERE workflow_id = $1 ORDER BY ord", [wr.workflow_id]);
  return { wr, steps };
}

const save = (wr: WrRow, status: string, error: string | null = null) =>
  pool.query(
    `UPDATE workflow_runs SET status = $2, current_step = $3, context = $4, error = $5, finished_at = CASE WHEN $2 IN ('succeeded', 'failed', 'cancelled') THEN now() END WHERE id = $1`,
    [wr.id, status, wr.current_step, JSON.stringify(wr.context), error],
  );

/**
 * Moves a workflow run forward one step at a time. Agent steps start a child run and return; the child
 * calls back here when it finishes. Approval steps pause the workflow. Tool steps use a per-step
 * idempotency key, so resuming never repeats a side effect.
 */
export async function resumeWorkflow(tenant: string, id: number): Promise<void> {
  for (let guard = 0; guard < 20; guard++) {
    const l = await load(tenant, id);
    if (!l || ["succeeded", "failed", "cancelled"].includes(l.wr.status)) return;
    const { wr, steps } = l;
    const prev = wr.context.outputs.at(-1)?.output ?? "";
    const step = steps[wr.current_step];
    if (!step) return void (await save(wr, "succeeded"));

    if (step.kind === "agent") {
      const childId = wr.context.runs[String(wr.current_step)];
      if (childId) {
        const [child] = await query<{ status: string; output: string | null; error: string | null }>("SELECT status, output, error FROM runs WHERE id = $1", [childId]);
        if (child.status === "succeeded") {
          wr.context.outputs.push({ step: wr.current_step, kind: "agent", output: child.output ?? "" });
          wr.current_step++;
          await save(wr, "running");
          continue;
        }
        if (child.status === "failed" || child.status === "cancelled") return void (await save(wr, "failed", `Step ${wr.current_step + 1} run ${childId} ${child.status}: ${child.error ?? ""}`));
        if (child.status === "awaiting_approval") return void (await save(wr, "awaiting_approval"));
        return; // still running elsewhere
      }
      if (wr.status !== "running") return;
      try {
        const r = await engine.startRun({ id: wr.created_by, tenantId: tenant, via: "workflow" }, step.agent_id!, {
          input: fill(step.config.input_template ?? "{{prev}}", wr.input, prev).slice(0, 4000), workflowRunId: wr.id, idempotencyKey: `wf:${wr.id}:step:${wr.current_step}`,
        });
        wr.context.runs[String(wr.current_step)] = r.id;
        await save(wr, "running");
        await engine.advance(tenant, r.id);
      } catch (e) {
        return void (await save(wr, "failed", e instanceof Error ? e.message : "could not start the agent"));
      }
      continue; // re-read: the child may have finished, paused or still be running
    }

    if (step.kind === "approval") {
      if (wr.status === "awaiting_approval") return;
      await tx(async (c) => {
        await c.query(
          "INSERT INTO approvals (tenant_id, kind, workflow_run_id, summary, requested_by) SELECT $1, 'workflow_step', $2, $3, $4 WHERE NOT EXISTS (SELECT 1 FROM approvals WHERE workflow_run_id = $2 AND kind = 'workflow_step' AND status = 'pending')",
          [tenant, wr.id, `Workflow step ${wr.current_step + 1}: ${step.config.label ?? "approval"} — ${prev.slice(0, 160)}`, wr.created_by],
        );
        await c.query("UPDATE workflow_runs SET status = 'awaiting_approval' WHERE id = $1", [wr.id]);
      });
      return;
    }

    // tool step
    const result = await tx(async (c) => {
      const tool = await toolById(c, tenant, step.tool_id!);
      if (!tool || !tool.enabled) return { ok: false, result: { error: "tool is disabled" } };
      const args = Object.fromEntries(Object.entries(step.config.args ?? {}).map(([k, x]) => [k, fill(x, wr.input, prev).slice(0, 2000)]));
      const act = await recordAction(c, { tenantId: tenant, runId: null, workflowRunId: wr.id, tool, args, key: `wf:${wr.id}:step:${wr.current_step}`, needsApproval: false });
      return executeAction(c, tenant, act.id, [], null);
    }).catch((e: Error) => ({ ok: false, result: { error: e.message } }));
    if (!result.ok) return void (await save(wr, "failed", `Step ${wr.current_step + 1}: ${(result.result as { error?: string })?.error ?? "tool failed"}`));
    wr.context.outputs.push({ step: wr.current_step, kind: "tool", output: JSON.stringify(result.result) });
    wr.current_step++;
    await save(wr, "running");
  }
}

export async function getWorkflowRun(u: User, url: URL, id: number) {
  const tenant = readTenant(u, url);
  const [wr] = await query("SELECT id, workflow_id, status, current_step, input, context, error, created_by, created_at, finished_at FROM workflow_runs WHERE id = $1 AND tenant_id = $2", [id, tenant]);
  if (!wr) throw notFound("Workflow run not found");
  return wr;
}
