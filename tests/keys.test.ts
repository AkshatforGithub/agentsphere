import { beforeAll, describe, expect, it } from "vitest";
import { rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import * as keys from "@/lib/services/keys";
import { POST as runAgent } from "@/app/api/v1/agents/[id]/run/route";
import { POST as searchKb } from "@/app/api/v1/knowledge/search/route";
import { GET as usage } from "@/app/api/v1/usage/route";

beforeAll(async () => {
  await resetDb();
  delete process.env.GROQ_API_KEY;
});
const url = new URL("http://x/");
const req = (path: string, key: string | null, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://x${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
const ctx = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const agentId = async (name: string) => Number((await query<{ id: number }>("SELECT id FROM agents WHERE name = $1", [name]))[0].id);

describe("scoped API keys", () => {
  let runKey = "";
  let readKey = "";

  it("owner creates keys; only the hash is stored", async () => {
    await rejects(keys.createKey(users.ben, { name: "CI", scopes: ["agents:run"] }), 403);
    await rejects(keys.createKey(users.olivia, { name: "CI", scopes: ["admin:all"] }), 400);
    const k = await keys.createKey(users.olivia, { name: "Website widget", scopes: ["agents:run", "usage:read"] });
    runKey = k.key;
    readKey = (await keys.createKey(users.olivia, { name: "Search only", scopes: ["knowledge:read"] })).key;
    expect(runKey).toMatch(/^ask_[A-Za-z0-9]{32}$/);
    const list = await keys.listKeys(users.olivia, url);
    expect(JSON.stringify(list)).not.toContain(runKey);
    const [row] = await query<{ key_hash: string }>("SELECT key_hash FROM api_keys WHERE id = $1", [k.id]);
    expect(row.key_hash).toHaveLength(64);
  });

  it("runs an agent through the public API", async () => {
    const res = await runAgent(req("/api/v1/agents/x/run", runKey, { input: "what is 12*12" }, { "idempotency-key": "widget-1" }), ctx(await agentId("Ops Calculator")));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: "succeeded", replayed: false });
    expect(body.output).toContain("144");
    const again = await (await runAgent(req("/api/v1/agents/x/run", runKey, { input: "what is 12*12" }, { "idempotency-key": "widget-1" }), ctx(await agentId("Ops Calculator")))).json();
    expect(again).toMatchObject({ id: body.id, replayed: true });
    const [run] = await query("SELECT via, created_by FROM runs WHERE id = $1", [body.id]);
    expect(run).toMatchObject({ via: "api_key" });
  });

  it("enforces scopes, tenant and validity", async () => {
    expect((await runAgent(req("/api/v1/agents/x/run", readKey, { input: "hi" }), ctx(1))).status).toBe(403);
    expect((await runAgent(req("/api/v1/agents/x/run", runKey, { input: "hi" }), ctx(await agentId("Contract Helper")))).status).toBe(404);
    expect((await runAgent(req("/api/v1/agents/x/run", null, { input: "hi" }), ctx(1))).status).toBe(401);
    expect((await runAgent(req("/api/v1/agents/x/run", "ask_" + "x".repeat(32), { input: "hi" }), ctx(1))).status).toBe(401);
    expect((await runAgent(req("/api/v1/agents/x/run", runKey, { input: "" }), ctx(1))).status).toBe(400);
  });

  it("knowledge and usage endpoints stay inside the key's tenant", async () => {
    const res = await searchKb(req("/api/v1/knowledge/search", readKey, { query: "retainer rate per hour" }), {});
    expect(JSON.stringify(await res.json())).not.toContain("$450");
    const u = await (await usage(req("/api/v1/usage", runKey), {})).json();
    expect(u).toMatchObject({ plan: "pro" });
    expect(u.tokens_used).toBeGreaterThan(0);
  });

  it("revoked keys stop working and the attempt is logged", async () => {
    const [k] = await query<{ id: number }>("SELECT id FROM api_keys WHERE name = 'Website widget'");
    await keys.revokeKey(users.olivia, k.id);
    await rejects(keys.revokeKey(users.olivia, k.id), 404);
    const res = await runAgent(req("/api/v1/agents/x/run", runKey, { input: "hi" }), ctx(1));
    expect(res.status).toBe(401);
    expect(JSON.stringify(await res.json())).not.toContain(runKey);
    const [{ n }] = await query<{ n: number }>("SELECT count(*)::int AS n FROM security_events WHERE kind = 'invalid_key'");
    expect(n).toBe(2);
  });
});
