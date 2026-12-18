import { handle } from "@/lib/errors";
import { pool } from "@/lib/db";
import { keyPrincipal } from "@/lib/services/keys";
import { quotaFor } from "@/lib/usage";

/** Public API: this month's usage against the plan quota (scope usage:read). */
export const GET = handle(async (req) => {
  const key = await keyPrincipal(req, "usage:read");
  const q = await quotaFor(pool, key.tenantId);
  return { plan: q.plan_id, tokens_used: q.tokens_used, monthly_tokens: q.monthly_tokens, runs_today: q.runs_today, runs_per_day: q.runs_per_day, cost_month_usd: q.cost_month };
});
