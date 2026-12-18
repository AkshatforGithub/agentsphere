import { beforeAll, describe, expect, it } from "vitest";
import { rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import { can } from "@/lib/access";
import * as org from "@/lib/services/org";
import * as agents from "@/lib/services/agents";

beforeAll(resetDb);
const url = (q = "") => new URL(`http://x/${q}`);
const page = { page: 1, limit: 50, offset: 0 };
const triageId = async () => Number((await query<{ id: string }>("SELECT id FROM agents WHERE name = 'Support Triage'"))[0].id);

describe("tenants and RBAC", () => {
  it("permission matrix", () => {
    expect(can(users.ben, "agents.edit")).toBe(true);
    expect(can(users.ben, "prompts.review")).toBe(false);
    expect(can(users.ada, "runs.create")).toBe(false);
    expect(can(users.omar, "approvals.decide")).toBe(true);
    expect(can(users.pat, "ops.manage")).toBe(true);
  });

  it("each tenant only sees its own agents", async () => {
    const acme = await agents.listAgents(users.ben, url());
    const globex = await agents.listAgents(users.gus, url());
    expect(acme.map((a) => a.name)).toEqual(["Support Triage", "Ops Calculator"]);
    expect(globex.map((a) => a.name)).toEqual(["Contract Helper"]);
  });

  it("a user can't open another tenant's agent, even with ?tenant=", async () => {
    const id = await triageId();
    await rejects(agents.getAgent(users.gus, url("?tenant=acme"), id), 404);
  });

  it("admin reads any tenant but can't write", async () => {
    const list = await agents.listAgents(users.pat, url("?tenant=globex"));
    expect(list).toHaveLength(1);
    await rejects(agents.listAgents(users.pat, url()), 400);
    await rejects(agents.createAgent(users.pat, { name: "X", system_prompt: "You are an agent." }), 403);
  });

  it("auditor reads the audit log, operator can't", async () => {
    const log = await org.auditLog(users.ada, url(), page);
    expect(log.items.length).toBeGreaterThan(0);
    await rejects(org.auditLog(users.omar, url(), page), 403);
  });
});

describe("agent builder and prompt versions", () => {
  let agentId = 0;

  it("creates an agent with a v1 draft and validates input", async () => {
    await rejects(agents.createAgent(users.ben, { name: "x", system_prompt: "short" }), 400);
    await rejects(agents.createAgent(users.omar, { name: "Refunds", system_prompt: "You handle refunds politely." }), 403);
    const a = await agents.createAgent(users.ben, { name: "Refunds", system_prompt: "You handle refunds politely.", provider: "mock" });
    agentId = a.id;
    const full = await agents.getAgent(users.ben, url(), agentId);
    expect(full.prompts).toHaveLength(1);
    expect(full.prompts[0].status).toBe("draft");
    await rejects(agents.createAgent(users.ben, { name: "Refunds", system_prompt: "duplicate name here" }), 409, "DUPLICATE");
  });

  it("plan limits cap steps and cost", async () => {
    await rejects(agents.updateAgent(users.gus, Number((await query<{ id: string }>("SELECT id FROM agents WHERE name = 'Contract Helper'"))[0].id), { max_steps: 9 }), 400);
  });

  it("allowlist only accepts the tenant's own tools", async () => {
    const [globexTool] = await query<{ id: string }>("SELECT id FROM tools WHERE tenant_id = 'globex' LIMIT 1");
    await rejects(agents.setAgentTools(users.ben, agentId, { ids: [Number(globexTool.id)] }), 404);
    const [calc] = await query<{ id: string }>("SELECT id FROM tools WHERE tenant_id = 'acme' AND key = 'calculator'");
    const r = await agents.setAgentTools(users.ben, agentId, { ids: [Number(calc.id)] });
    expect(r.tools).toEqual(["calculator"]);
  });

  it("draft -> review -> publish needs a second person", async () => {
    const id = await triageId();
    const full = await agents.getAgent(users.ben, url(), id);
    const draft = full.prompts.find((p) => p.status === "draft");
    await rejects(agents.createPromptDraft(users.ben, id, { system_prompt: "Another draft while one is open" }), 409, "OPEN_DRAFT");
    await agents.submitPrompt(users.ben, Number(draft!.id));
    await rejects(agents.editPromptDraft(users.ben, Number(draft!.id), { system_prompt: "edit after submit is refused" }), 409);
    await rejects(agents.reviewPrompt(users.ben, Number(draft!.id), { decision: "approve" }), 403);
    const r = await agents.reviewPrompt(users.olivia, Number(draft!.id), { decision: "approve", note: "ok" });
    expect(r.status).toBe("published");
    const after = await agents.getAgent(users.ben, url(), id);
    expect(after.published_version).toBe(3);
    expect(after.prompts.filter((p) => p.status === "published")).toHaveLength(1);
    await rejects(agents.reviewPrompt(users.olivia, Number(draft!.id), { decision: "approve" }), 409);
  });

  it("owner can't approve a prompt they wrote", async () => {
    const id = await triageId();
    const d = await agents.createPromptDraft(users.olivia, id, { system_prompt: "Owner wrote this prompt version." });
    await agents.submitPrompt(users.olivia, d.id);
    await rejects(agents.reviewPrompt(users.olivia, d.id, { decision: "approve" }), 403);
  });

  it("diff and releases", async () => {
    const id = await triageId();
    const d = await agents.promptDiff(users.ben, url(), id, 2, 3);
    expect(d.lines.some((l) => l.op === "add")).toBe(true);
    expect(d.lines.some((l) => l.op === "del")).toBe(true);
    await rejects(agents.createRelease(users.olivia, id, { tag: "1.1" }), 400);
    const rel = await agents.createRelease(users.olivia, id, { tag: "v1.1.0" });
    expect(rel.prompt_version).toBe(3);
    expect(rel.tool_versions).toMatchObject({ knowledge_search: 1, send_email: 1 });
    await rejects(agents.createRelease(users.olivia, id, { tag: "v1.1.0" }), 409, "DUPLICATE_TAG");
    await rejects(agents.createRelease(users.ben, id, { tag: "v1.2.0" }), 403);
  });

  it("every change is in the audit log", async () => {
    const rows = await query("SELECT action FROM audit_log WHERE tenant_id = 'acme' AND actor IN ('ben', 'olivia')");
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["agent.create", "agent.tools", "prompt.submit", "prompt.publish", "release.create"]));
  });
});
