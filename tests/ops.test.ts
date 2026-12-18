import { beforeAll, describe, expect, it } from "vitest";
import { rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import * as ops from "@/lib/services/ops";
import * as runs from "@/lib/services/runs";
import * as providers from "@/lib/services/providers";

beforeAll(async () => {
  await resetDb();
  delete process.env.GROQ_API_KEY;
});

describe("ops and incidents", () => {
  it("is admin-only", async () => {
    await rejects(ops.overview(users.olivia), 403);
    await rejects(ops.setTenantStatus(users.olivia, "globex", { status: "suspended" }), 403);
  });

  it("detects a token spike, runaway runs, blocked access and provider outages", async () => {
    await query("INSERT INTO usage_events (tenant_id, provider, model, tokens_in, tokens_out, cost_usd) VALUES ('acme', 'groq', 'm', 40000, 9000, 0.01)");
    await query("INSERT INTO security_events (tenant_id, kind) VALUES ('acme', 'loop_guard'), ('acme', 'cross_tenant'), ('globex', 'tool_blocked')");
    await providers.setOutage(users.pat, "groq", { forced_outage: true });
    const o = await ops.overview(users.pat);
    const kinds = o.alerts.map((a) => a.kind);
    expect(kinds).toEqual(expect.arrayContaining(["token_spike", "runaway", "cross_tenant", "tool_blocked", "provider"]));
    expect(o.alerts[0].severity).toBe("critical");
    expect(o.alerts.every((a) => a.runbook.length > 20)).toBe(true);
    await providers.setOutage(users.pat, "groq", { forced_outage: false });
  });

  it("finds stuck runs", async () => {
    await query("INSERT INTO runs (tenant_id, agent_id, prompt_version, input, max_steps, max_cost_usd, deadline_at, created_by, created_at) SELECT 'acme', id, 1, 'x', 3, 0.01, now(), 'omar', now() - interval '10 minutes' FROM agents WHERE name = 'Ops Calculator'");
    const o = await ops.overview(users.pat);
    expect(o.stuck.length).toBe(1);
  });

  it("kill switch suspends a tenant", async () => {
    await ops.setTenantStatus(users.pat, "globex", { status: "suspended" });
    const [a] = await query<{ id: number }>("SELECT id FROM agents WHERE name = 'Contract Helper'");
    await rejects(runs.startRun(users.grace, { agent_id: a.id, input: "hi" }, null), 403, "TENANT_SUSPENDED");
    await ops.setTenantStatus(users.pat, "globex", { status: "active" });
    await rejects(ops.setTenantStatus(users.pat, "nope", { status: "active" }), 404);
  });
});
