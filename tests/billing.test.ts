import { beforeAll, describe, expect, it } from "vitest";
import { rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import * as billing from "@/lib/services/billing";

beforeAll(resetDb);
const url = new URL("http://x/");
const period = new Date().toISOString().slice(0, 7);

describe("usage and billing simulation", () => {
  it("summarizes usage against the plan", async () => {
    const s = await billing.usageSummary(users.ada, url);
    expect(s.quota.plan_id).toBe("pro");
    expect(s.quota.tokens_used).toBeGreaterThan(0);
    expect(s.daily).toHaveLength(14);
    expect(s.preview.total_cents).toBe(s.preview.base_cents + s.preview.usage_cents);
    const g = await billing.usageSummary(users.grace, url);
    expect(g.quota.tokens_used).toBeLessThan(s.quota.tokens_used);
  });

  it("issues one invoice per month", async () => {
    await rejects(billing.issueInvoice(users.ben, { period }), 403);
    await rejects(billing.issueInvoice(users.olivia, { period: "2099-01" }), 400);
    const a = await billing.issueInvoice(users.olivia, { period });
    const b = await billing.issueInvoice(users.olivia, { period });
    expect(a.replayed).toBe(false);
    expect(b).toMatchObject({ id: a.id, replayed: true });
    expect(a.total_cents).toBe(4900 + a.usage_cents);
  });

  it("plan changes respect usage and clamp agent limits", async () => {
    await rejects(billing.changePlan(users.olivia, { plan_id: "free" }), 400);
    await rejects(billing.changePlan(users.olivia, { plan_id: "pro" }), 409);
    await rejects(billing.changePlan(users.olivia, { plan_id: "gold" }), 404);
    await billing.changePlan(users.olivia, { plan_id: "enterprise" });
    await query("UPDATE agents SET max_steps = 15 WHERE tenant_id = 'acme' AND name = 'Ops Calculator'");
    await query("DELETE FROM usage_events WHERE tenant_id = 'acme'");
    await billing.changePlan(users.olivia, { plan_id: "free" });
    const [a] = await query<{ max_steps: number }>("SELECT max_steps FROM agents WHERE name = 'Ops Calculator'");
    expect(a.max_steps).toBe(5);
    const log = await query("SELECT action FROM audit_log WHERE action = 'plan.change'");
    expect(log).toHaveLength(2);
  });
});
