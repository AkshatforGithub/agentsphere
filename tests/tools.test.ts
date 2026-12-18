import { beforeAll, describe, expect, it } from "vitest";
import { rejects, resetDb, users } from "./helpers";
import { query, tx } from "@/lib/db";
import { calculate } from "@/lib/agents/calculator";
import { checkSchemaDef, validateArgs, type Schema } from "@/lib/agents/schema";
import { executeAction, recordAction, toolById } from "@/lib/agents/tools";
import { open } from "@/lib/security/crypto";
import * as tools from "@/lib/services/tools";

beforeAll(resetDb);
const url = new URL("http://x/");
const toolId = async (tenant: string, key: string) => Number((await query<{ id: number }>("SELECT id FROM tools WHERE tenant_id = $1 AND key = $2", [tenant, key]))[0].id);

describe("tool schemas", () => {
  const schema: Schema = { type: "object", properties: { to: { type: "string", format: "email", maxLength: 50 }, n: { type: "integer", minimum: 1 } }, required: ["to"], additionalProperties: false };
  it("validates arguments", () => {
    expect(validateArgs(schema, { to: "a@b.co", n: 2 })).toEqual([]);
    expect(validateArgs(schema, { n: 0 })).toEqual(["args.to is required", "args.n is below 1"]);
    expect(validateArgs(schema, { to: "nope", extra: 1 })).toEqual(["args.to must be an email", "args.extra is not allowed"]);
    expect(validateArgs(schema, "x")).toEqual(["args must be an object"]);
  });
  it("only accepts the supported subset", () => {
    expect(checkSchemaDef(schema)).toEqual([]);
    expect(checkSchemaDef({ type: "object", properties: { q: { type: "string" } } }).length).toBeGreaterThan(0);
    expect(checkSchemaDef({ type: "object", additionalProperties: false, $ref: "#/x" })).toContain("$.$ref is not a supported keyword");
  });
  it("calculator never evals", () => {
    expect(calculate("(2+3)*4 - 10/4")).toBe(17.5);
    expect(() => calculate("process.exit()")).toThrow();
    expect(() => calculate("1/0")).toThrow("Division by zero");
  });
});

describe("tool registry", () => {
  it("lists tools with masked secrets only", async () => {
    const list = await tools.listTools(users.ben, url);
    const weather = list.find((t) => t.key === "weather_lookup")!;
    expect(weather.secret_masked).toMatch(/^••••/);
    expect(JSON.stringify(list)).not.toContain("wx_live_");
    const secrets = await tools.listSecrets(users.ada, url);
    expect(JSON.stringify(secrets)).not.toMatch(/ciphertext|wx_live_|smtp-acme/);
  });

  it("secrets are encrypted at rest and bound to their tenant", async () => {
    await rejects(tools.putSecret(users.ben, { name: "CRM_TOKEN", value: "crm-secret-123" }), 403);
    await rejects(tools.putSecret(users.olivia, { name: "bad name", value: "crm-secret-123" }), 400);
    const s = await tools.putSecret(users.olivia, { name: "CRM_TOKEN", value: "crm-secret-123" });
    expect(s).toMatchObject({ masked: "••••-123", rotated: false });
    const r = await tools.putSecret(users.olivia, { name: "CRM_TOKEN", value: "crm-secret-456" });
    expect(r.rotated).toBe(true);
    const [row] = await query<{ ciphertext: string; iv: string; tag: string }>("SELECT ciphertext, iv, tag FROM secrets WHERE tenant_id = 'acme' AND name = 'CRM_TOKEN'");
    expect(row.ciphertext).not.toContain("crm-secret");
    expect(open(row, "acme:CRM_TOKEN")).toBe("crm-secret-456");
    expect(() => open(row, "globex:CRM_TOKEN")).toThrow();
  });

  it("schema change needs owner review before it takes effect", async () => {
    const id = await toolId("acme", "create_ticket");
    await rejects(tools.proposeToolVersion(users.ben, id, { input_schema: { type: "object", properties: { subject: { type: "string" } } }, changelog: "bad" }), 400);
    const v = await tools.proposeToolVersion(users.ben, id, {
      input_schema: { type: "object", properties: { subject: { type: "string", maxLength: 80 }, priority: { type: "string", enum: ["low", "normal", "high", "urgent"] } }, required: ["subject", "priority"], additionalProperties: false },
      changelog: "Add urgent priority",
    });
    expect(v.version).toBe(2);
    let t = (await tools.listTools(users.ben, url)).find((x) => x.key === "create_ticket")!;
    expect(t.current_version).toBe(1);
    await rejects(tools.reviewToolVersion(users.ben, v.id, { decision: "approve" }), 403);
    await tools.reviewToolVersion(users.olivia, v.id, { decision: "approve" });
    t = (await tools.listTools(users.ben, url)).find((x) => x.key === "create_ticket")!;
    expect(t.current_version).toBe(2);
  });

  it("only an owner can switch off approval on a side-effect tool", async () => {
    const id = await toolId("acme", "send_email");
    await rejects(tools.updateTool(users.ben, id, { requires_approval: false }), 403);
    await rejects(tools.updateTool(users.olivia, await toolId("acme", "calculator"), { requires_approval: true }), 400);
    await tools.updateTool(users.ben, id, { description: "Sends email via the sandbox outbox." });
  });
});

describe("tool actions", () => {
  it("execute once per idempotency key", async () => {
    const id = await toolId("acme", "create_ticket");
    const run = () => tx(async (c) => {
      const tool = (await toolById(c, "acme", id))!;
      const a = await recordAction(c, { tenantId: "acme", runId: null, workflowRunId: null, tool, args: { subject: "Printer on fire", priority: "high" }, key: "test-ticket-1", needsApproval: false });
      return executeAction(c, "acme", a.id, [], null);
    });
    const first = await run();
    const second = await run();
    expect(first.ok).toBe(true);
    expect(second.result).toEqual(first.result);
    const [{ n }] = await query<{ n: number }>("SELECT count(*)::int AS n FROM sandbox_tickets WHERE subject = 'Printer on fire'");
    expect(n).toBe(1);
  });

  it("bad arguments and missing approval fail safely", async () => {
    const email = await toolId("acme", "send_email");
    await expect(tx(async (c) => {
      const tool = (await toolById(c, "acme", email))!;
      const a = await recordAction(c, { tenantId: "acme", runId: null, workflowRunId: null, tool, args: { to: "x@y.co", subject: "Hi", body: "Hello" }, key: "test-mail-1", needsApproval: true });
      return executeAction(c, "acme", a.id, [], null);
    })).rejects.toThrow("waiting for approval");
    const calc = await toolId("acme", "calculator");
    const r = await tx(async (c) => {
      const tool = (await toolById(c, "acme", calc))!;
      const a = await recordAction(c, { tenantId: "acme", runId: null, workflowRunId: null, tool, args: { expression: "2/0" }, key: "test-calc-1", needsApproval: false });
      return executeAction(c, "acme", a.id, [], null);
    });
    expect(r).toEqual({ ok: false, result: { error: "Division by zero" } });
  });

  it("crm lookup is scoped to the tenant", async () => {
    const crm = await toolId("acme", "crm_lookup");
    const r = await tx(async (c) => {
      const tool = (await toolById(c, "acme", crm))!;
      const a = await recordAction(c, { tenantId: "acme", runId: null, workflowRunId: null, tool, args: { email: "counsel@initech.test" }, key: "test-crm-1", needsApproval: false });
      return executeAction(c, "acme", a.id, [], null);
    });
    expect(r.result).toEqual({ found: false });
  });
});
