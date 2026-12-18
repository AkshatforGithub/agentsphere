import { z } from "zod";
import { handle } from "@/lib/errors";
import { body, idParam, parse } from "@/lib/validate";
import { keyPrincipal } from "@/lib/services/keys";
import { advance, startRun } from "@/lib/agents/engine";
import { query } from "@/lib/db";

export const maxDuration = 60;

const Input = z.object({ input: z.string().trim().min(1).max(4000) });

/**
 * Public API: runs an agent with a tenant API key (scope agents:run) and waits for the result.
 * Send Idempotency-Key to make retries safe. A run that pauses for approval returns status awaiting_approval.
 */
export const POST = handle(async (req, ctx: RouteContext<"/api/v1/agents/[id]/run">) => {
  const key = await keyPrincipal(req, "agents:run");
  const agentId = idParam((await ctx.params).id);
  const { input } = parse(Input, await body(req));
  const idem = req.headers.get("idempotency-key")?.slice(0, 100) || null;
  const r = await startRun({ id: `key:${key.keyId}`, tenantId: key.tenantId, via: "api_key" }, agentId, { input, idempotencyKey: idem });
  if (!r.replayed) await advance(key.tenantId, r.id);
  const [run] = await query(
    "SELECT id, status, output, error_code, error, step_count, tokens_in + tokens_out AS tokens, cost_usd::float8 AS cost_usd FROM runs WHERE id = $1 AND tenant_id = $2",
    [r.id, key.tenantId],
  );
  return { ...run, replayed: r.replayed };
});
