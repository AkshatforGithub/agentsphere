import { beforeAll, describe, expect, it } from "vitest";
import { rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import * as wf from "@/lib/services/workflows";
import * as runs from "@/lib/services/runs";

beforeAll(async () => {
  await resetDb();
  delete process.env.GROQ_API_KEY;
});
const url = new URL("http://x/");
const id = async (table: string, col: string, v: string) => Number((await query<{ id: number }>(`SELECT id FROM ${table} WHERE tenant_id = 'acme' AND ${col} = $1`, [v]))[0].id);

describe("workflows", () => {
  it("validates the definition", async () => {
    const calc = await id("agents", "name", "Ops Calculator");
    const email = await id("tools", "key", "send_email");
    await rejects(wf.createWorkflow(users.omar, { name: "Bad flow", steps: [{ kind: "agent", agent_id: calc }] }), 403);
    await rejects(wf.createWorkflow(users.ben, { name: "Bad flow", steps: [] }), 400);
    await rejects(wf.createWorkflow(users.ben, { name: "Bad flow", steps: [{ kind: "tool", tool_id: email, args: { to: "a@b.co", subject: "s", body: "b" } }] }), 400);
    await rejects(wf.createWorkflow(users.ben, { name: "Bad flow", steps: [{ kind: "tool", tool_id: await id("tools", "key", "create_ticket"), args: { subject: "s", priority: "asap" } }] }), 400);
    const globexAgent = Number((await query<{ id: number }>("SELECT id FROM agents WHERE tenant_id = 'globex'"))[0].id);
    await rejects(wf.createWorkflow(users.ben, { name: "Bad flow", steps: [{ kind: "agent", agent_id: globexAgent }] }), 404);
    const ok = await wf.createWorkflow(users.ben, {
      name: "Quote and notify",
      steps: [
        { kind: "agent", agent_id: calc, input_template: "{{input}}" },
        { kind: "approval", label: "Manager check" },
        { kind: "tool", tool_id: email, args: { to: "ops@acme.test", subject: "Quote", body: "Result: {{prev}}" } },
      ],
    });
    expect(ok.steps).toBe(3);
  });

  it("runs agent -> approval -> tool and sends exactly once", async () => {
    const w = (await wf.listWorkflows(users.omar, url)).find((x) => x.name === "Quote and notify")!;
    const { id: runId, tenant } = await wf.startWorkflow(users.omar, w.id, { input: "what is 125*4" });
    await wf.resumeWorkflow(tenant, runId);
    let r = await wf.getWorkflowRun(users.omar, url, runId);
    expect(r).toMatchObject({ status: "awaiting_approval", current_step: 1 });
    const ap = (await runs.listApprovals(users.olivia, url)).find((a) => a.workflow_run_id === runId)!;
    await rejects(runs.decide(users.omar, ap.id as number, { decision: "approve" }), 403);
    const d = await runs.decide(users.olivia, ap.id as number, { decision: "approve" });
    await runs.continueAfter("acme", d);
    await runs.continueAfter("acme", d); // a duplicate resume must not send twice
    r = await wf.getWorkflowRun(users.omar, url, runId);
    expect(r.status).toBe("succeeded");
    const [mail] = await query<{ body: string }>("SELECT body FROM sandbox_outbox WHERE to_address = 'ops@acme.test'");
    expect(mail.body).toContain("125*4 = 500");
    const [{ n }] = await query<{ n: number }>("SELECT count(*)::int AS n FROM sandbox_outbox WHERE to_address = 'ops@acme.test'");
    expect(n).toBe(1);
  });

  it("seeded VIP workflow: triage, sign-off, then a high-priority ticket", async () => {
    const w = (await wf.listWorkflows(users.omar, url)).find((x) => x.name === "VIP escalation")!;
    const { id: runId } = await wf.startWorkflow(users.omar, w.id, { input: "Checkout page is broken for jane@northwind.test" });
    await wf.resumeWorkflow("acme", runId);
    let r = await wf.getWorkflowRun(users.omar, url, runId);
    expect(r.status).toBe("awaiting_approval");
    const ap = (await runs.listApprovals(users.olivia, url)).find((a) => a.workflow_run_id === runId)!;
    await runs.continueAfter("acme", await runs.decide(users.olivia, ap.id as number, { decision: "approve" }));
    r = await wf.getWorkflowRun(users.omar, url, runId);
    expect(r.status).toBe("succeeded");
    const [t] = await query<{ subject: string; priority: string }>("SELECT subject, priority FROM sandbox_tickets ORDER BY id DESC LIMIT 1");
    expect(t).toMatchObject({ subject: "VIP escalation: Checkout page is broken for jane@northwind.test", priority: "high" });
  });

  it("a rejected approval fails the workflow", async () => {
    const w = (await wf.listWorkflows(users.omar, url)).find((x) => x.name === "Quote and notify")!;
    const { id: runId } = await wf.startWorkflow(users.omar, w.id, { input: "what is 2+2" });
    await wf.resumeWorkflow("acme", runId);
    const ap = (await runs.listApprovals(users.olivia, url)).find((a) => a.workflow_run_id === runId)!;
    await runs.continueAfter("acme", await runs.decide(users.olivia, ap.id as number, { decision: "reject", note: "no" }));
    const r = await wf.getWorkflowRun(users.omar, url, runId);
    expect(r).toMatchObject({ status: "failed" });
    await rejects(wf.startWorkflow(users.ada, w.id, { input: "x" }), 403);
  });
});
