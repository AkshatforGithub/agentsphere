import type { PoolClient } from "pg";
import { open } from "../security/crypto";
import { calculate } from "./calculator";
import { validateArgs, type Schema } from "./schema";
import { searchChunks } from "../knowledge/search";
import { securityEvent } from "../audit";

export type ToolRow = {
  id: number;
  key: string;
  name: string;
  description: string;
  handler: string;
  side_effect: boolean;
  requires_approval: boolean;
  secret_id: number | null;
  enabled: boolean;
  current_version: number;
  input_schema: Schema;
};

export class ToolError extends Error {}

/** Tools the agent may call: its allowlist, enabled tools only, with the published schema. */
export async function allowedTools(db: PoolClient | { query: PoolClient["query"] }, tenantId: string, agentId: number): Promise<ToolRow[]> {
  const { rows } = await db.query(
    `SELECT t.id, t.key, t.name, t.description, t.handler, t.side_effect, t.requires_approval, t.secret_id, t.enabled, t.current_version, v.input_schema
     FROM agent_tools x JOIN tools t ON t.id = x.tool_id AND t.tenant_id = x.tenant_id
     JOIN tool_versions v ON v.tool_id = t.id AND v.version = t.current_version
     WHERE x.agent_id = $1 AND x.tenant_id = $2 AND t.enabled ORDER BY t.key`,
    [agentId, tenantId],
  );
  return rows as ToolRow[];
}

export async function toolById(c: PoolClient, tenantId: string, toolId: number): Promise<ToolRow | null> {
  const { rows: [t] } = await c.query(
    `SELECT t.id, t.key, t.name, t.description, t.handler, t.side_effect, t.requires_approval, t.secret_id, t.enabled, t.current_version, v.input_schema
     FROM tools t JOIN tool_versions v ON v.tool_id = t.id AND v.version = t.current_version WHERE t.id = $1 AND t.tenant_id = $2`,
    [toolId, tenantId],
  );
  return (t as ToolRow) ?? null;
}

async function secretValue(c: PoolClient, tenantId: string, secretId: number | null): Promise<string | null> {
  if (!secretId) return null;
  const { rows: [s] } = await c.query("SELECT name, ciphertext, iv, tag FROM secrets WHERE id = $1 AND tenant_id = $2", [secretId, tenantId]);
  return s ? open(s, `${tenantId}:${s.name}`) : null;
}

/** Decrypted secret values of a tenant, used only to scrub them from outputs. */
export async function tenantSecretValues(c: PoolClient | { query: PoolClient["query"] }, tenantId: string): Promise<string[]> {
  const { rows } = await c.query("SELECT name, ciphertext, iv, tag FROM secrets WHERE tenant_id = $1", [tenantId]);
  return rows.map((s) => open(s, `${tenantId}:${s.name}`));
}

const WEATHER: Record<string, { temp_c: number; conditions: string }> = {
  london: { temp_c: 9, conditions: "light rain" },
  "new york": { temp_c: 4, conditions: "clear" },
  toronto: { temp_c: -2, conditions: "snow showers" },
  berlin: { temp_c: 6, conditions: "overcast" },
  mumbai: { temp_c: 31, conditions: "humid, sunny" },
  "san francisco": { temp_c: 14, conditions: "fog clearing" },
};

type Ctx = { tenantId: string; actionId: number; sourceIds: number[]; runId: number | null };

async function runHandler(c: PoolClient, tool: ToolRow, args: Record<string, string>, ctx: Ctx): Promise<unknown> {
  switch (tool.handler) {
    case "calculator":
      try {
        return { expression: args.expression, result: calculate(args.expression) };
      } catch (e) {
        throw new ToolError((e as Error).message);
      }
    case "knowledge_search": {
      const passages = await searchChunks(c, ctx.tenantId, ctx.sourceIds, args.query, 3);
      const withheld = passages.filter((p) => p.flagged);
      if (withheld.length) await securityEvent(c, ctx.tenantId, "prompt_injection", { where: "retrieval", chunks: withheld.map((p) => p.chunk_id) }, ctx.runId);
      return { passages: passages.map(({ document, content, score }) => ({ document, content, score })) };
    }
    case "weather_lookup": {
      const key = await secretValue(c, ctx.tenantId, tool.secret_id);
      if (!key?.startsWith("wx_live_")) throw new ToolError("Weather API credential is missing or invalid");
      const w = WEATHER[args.city.trim().toLowerCase()];
      if (!w) throw new ToolError(`No sandbox weather for ${args.city}`);
      return { city: args.city, ...w };
    }
    case "crm_lookup": {
      const { rows: [cust] } = await c.query("SELECT email, name, plan, open_tickets FROM sandbox_customers WHERE tenant_id = $1 AND lower(email) = lower($2)", [ctx.tenantId, args.email]);
      return cust ? { found: true, customer: cust } : { found: false };
    }
    case "create_ticket": {
      await c.query("INSERT INTO sandbox_tickets (tenant_id, tool_action_id, subject, priority) VALUES ($1, $2, $3, $4) ON CONFLICT (tool_action_id) DO NOTHING", [ctx.tenantId, ctx.actionId, args.subject, args.priority]);
      const { rows: [t] } = await c.query("SELECT id FROM sandbox_tickets WHERE tool_action_id = $1", [ctx.actionId]);
      return { ticket: `TCK-${t.id}`, priority: args.priority };
    }
    case "send_email": {
      const pw = await secretValue(c, ctx.tenantId, tool.secret_id);
      if (!pw) throw new ToolError("SMTP credential is missing");
      await c.query("INSERT INTO sandbox_outbox (tenant_id, tool_action_id, to_address, subject, body) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tool_action_id) DO NOTHING", [ctx.tenantId, ctx.actionId, args.to, args.subject, args.body]);
      const { rows: [m] } = await c.query("SELECT id FROM sandbox_outbox WHERE tool_action_id = $1", [ctx.actionId]);
      return { sent: true, message_id: `MSG-${m.id}`, to: args.to };
    }
  }
  throw new ToolError(`Unknown handler ${tool.handler}`);
}

export type ActionRow = { id: number; status: string; result: unknown; args: Record<string, string>; tool_id: number; replayed?: boolean };

/**
 * Records a tool call under an idempotency key. A repeat with the same key returns the existing action
 * instead of creating (and later executing) a second one.
 */
export async function recordAction(
  c: PoolClient,
  a: { tenantId: string; runId: number | null; workflowRunId: number | null; tool: ToolRow; args: unknown; key: string; needsApproval: boolean },
): Promise<ActionRow> {
  const { rows: [row] } = await c.query(
    `INSERT INTO tool_actions (tenant_id, run_id, workflow_run_id, tool_id, tool_version, idempotency_key, args, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id, status, result, args, tool_id`,
    [a.tenantId, a.runId, a.workflowRunId, a.tool.id, a.tool.current_version, a.key, JSON.stringify(a.args), a.needsApproval ? "pending_approval" : "pending"],
  );
  if (row) return row as ActionRow;
  const { rows: [prev] } = await c.query("SELECT id, status, result, args, tool_id FROM tool_actions WHERE tenant_id = $1 AND idempotency_key = $2", [a.tenantId, a.key]);
  return { ...(prev as ActionRow), replayed: true };
}

/** Executes a recorded action once. Already executed actions return their stored result. */
export async function executeAction(c: PoolClient, tenantId: string, actionId: number, sourceIds: number[], runId: number | null): Promise<{ ok: boolean; result: unknown }> {
  const { rows: [act] } = await c.query("SELECT id, status, result, args, tool_id FROM tool_actions WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [actionId, tenantId]);
  if (!act) throw new ToolError("Tool action not found");
  if (act.status === "executed") return { ok: true, result: act.result };
  if (act.status === "rejected" || act.status === "failed") return { ok: false, result: act.result };
  if (act.status === "pending_approval") throw new ToolError("This action is waiting for approval");
  const tool = await toolById(c, tenantId, act.tool_id);
  if (!tool || !tool.enabled) throw new ToolError("Tool is disabled");
  const errs = validateArgs(tool.input_schema, act.args);
  if (errs.length) throw new ToolError(errs.join("; "));
  try {
    const result = await runHandler(c, tool, act.args, { tenantId, actionId, sourceIds, runId });
    await c.query("UPDATE tool_actions SET status = 'executed', result = $2, executed_at = now() WHERE id = $1", [actionId, JSON.stringify(result)]);
    return { ok: true, result };
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    const result = { error: e.message };
    await c.query("UPDATE tool_actions SET status = 'failed', result = $2, executed_at = now() WHERE id = $1", [actionId, JSON.stringify(result)]);
    return { ok: false, result };
  }
}
