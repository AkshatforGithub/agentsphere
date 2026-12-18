import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { rejects, resetDb, users } from "./helpers";
import { query } from "@/lib/db";
import * as gateway from "@/lib/agents/gateway";
import { parseAction, buildSystem, taskMessage } from "@/lib/agents/protocol";
import * as providers from "@/lib/services/providers";

const real = { ...gateway.providers };
beforeAll(async () => {
  await resetDb();
});
afterEach(async () => {
  gateway.providers.groq = real.groq;
  gateway.providers.mock = real.mock;
  await query("UPDATE provider_health SET forced_outage = false");
});

const fake = (name: "groq" | "mock", impl: () => Promise<gateway.Completion>, configured = true): gateway.ModelProvider => ({
  ...real[name], configured: () => configured, timeoutMs: 300, complete: impl,
});
const req = { system: buildSystem("You help.", []), messages: [{ role: "user" as const, content: taskMessage("hello", false) }] };

describe("action parsing treats model output as untrusted", () => {
  it("accepts exactly the action schema", () => {
    expect(parseAction('ok {"type":"final","answer":"hi"}')).toEqual({ ok: true, action: { type: "final", answer: "hi" } });
    expect(parseAction('{"type":"tool","tool":"calculator","args":{"expression":"1+1"}}').ok).toBe(true);
    expect(parseAction("Sure, here you go").ok).toBe(false);
    expect(parseAction('{"type":"shell","cmd":"rm -rf /"}').ok).toBe(false);
    expect(parseAction('{"type":"final","answer":""}').ok).toBe(false);
    expect(parseAction("{not json}").ok).toBe(false);
  });
});

describe("provider gateway", () => {
  it("measures usage and cost", async () => {
    gateway.providers.mock = fake("mock", async () => ({ text: '{"type":"final","answer":"hi"}', tokensIn: 1000, tokensOut: 500 }));
    const r = await gateway.complete("mock", req);
    expect(r).toMatchObject({ provider: "mock", tokensIn: 1000, tokensOut: 500, fallbackFrom: null, attempts: 1 });
    expect(r.costUsd).toBeCloseTo((1000 * 0.5 + 500 * 1.5) / 1e6, 8);
  });

  it("retries a flaky provider once", async () => {
    let n = 0;
    gateway.providers.mock = fake("mock", async () => { if (++n === 1) throw new Error("503"); return { text: "{}", tokensIn: 1, tokensOut: 1 }; });
    const r = await gateway.complete("mock", req);
    expect(r.attempts).toBe(2);
  });

  it("times out a hung provider and falls back to the mock", async () => {
    gateway.providers.groq = fake("groq", () => new Promise(() => {}));
    const r = await gateway.complete("groq", req);
    expect(r.provider).toBe("mock");
    expect(r.fallbackFrom).toBe("groq");
    expect(r.errors[0]).toBe("groq: timed out");
  });

  it("skips a provider in a simulated outage and fails cleanly when all are down", async () => {
    gateway.providers.groq = fake("groq", async () => ({ text: "{}", tokensIn: 1, tokensOut: 1 }));
    await rejects(providers.setOutage(users.olivia, "groq", { forced_outage: true }), 403);
    await providers.setOutage(users.pat, "groq", { forced_outage: true });
    expect((await gateway.complete("groq", req)).provider).toBe("mock");
    await providers.setOutage(users.pat, "mock", { forced_outage: true });
    const err = await rejects(gateway.complete("groq", req), 503, "PROVIDER_UNAVAILABLE");
    expect(JSON.stringify(err)).not.toMatch(/gsk_|api key/i);
  });

  it("health reflects failures and config", async () => {
    gateway.providers.groq = fake("groq", async () => { throw new Error("boom"); });
    for (let i = 0; i < 2; i++) await gateway.complete("groq", req);
    const h = await providers.health(users.ada);
    const groq = h.find((p) => p.provider === "groq")!;
    expect(groq.consecutive_failures).toBeGreaterThanOrEqual(2);
    expect(groq.status).toBe("degraded");
  });

  it("without a key, groq agents go straight to the mock", () => {
    gateway.providers.groq = fake("groq", async () => ({ text: "", tokensIn: 0, tokensOut: 0 }), false);
    expect(gateway.providerOrder("groq").map((p) => p.name)).toEqual(["mock"]);
  });

  it("playground streams and records usage", async () => {
    const before = (await query<{ n: number }>("SELECT count(*)::int AS n FROM usage_events WHERE run_id IS NULL AND created_at > now() - interval '1 minute'"))[0].n;
    const r = await providers.playground(users.ben, { system_prompt: "You are a helpful agent.", message: "What is 2+2?", provider: "mock" });
    let text = "";
    for await (const t of r.tokens) text += t;
    expect(text).toContain("2+2 = 4");
    const after = (await query<{ n: number }>("SELECT count(*)::int AS n FROM usage_events WHERE run_id IS NULL AND created_at > now() - interval '1 minute'"))[0].n;
    expect(after).toBe(before + 1);
    await rejects(providers.playground(users.omar, { system_prompt: "You are a helpful agent.", message: "x" }), 403);
  });
});
