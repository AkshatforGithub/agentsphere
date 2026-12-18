import { createGroq } from "@ai-sdk/groq";
import { generateText, jsonSchema, streamText, tool } from "ai";
import { JSON_FORMAT_RULE, NATIVE_FORMAT_RULE, parseAction, type ToolSpec } from "./protocol";
import { pool, query } from "../db";
import { AppError, log } from "../errors";
import { withRetry } from "../retry";
import { estimateTokens } from "../knowledge/pipeline";
import { mockComplete } from "./mock-model";

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type CompletionRequest = { system: string; messages: ChatMessage[]; tools?: ToolSpec[]; maxTokens?: number; signal?: AbortSignal };
export type Completion = { text: string; tokensIn: number; tokensOut: number };

/** Every model provider implements this; the engine never talks to a vendor SDK directly. */
export interface ModelProvider {
  name: "groq" | "mock";
  model: string;
  /** USD per million tokens */
  pricing: { input: number; output: number };
  timeoutMs: number;
  configured(): boolean;
  complete(req: CompletionRequest): Promise<Completion>;
  stream(req: CompletionRequest): AsyncIterable<string>;
}

const groqModel = () => process.env.GROQ_MODEL || "openai/gpt-oss-120b";
const groqClient = () => createGroq({ apiKey: process.env.GROQ_API_KEY })(groqModel());

export const groqProvider: ModelProvider = {
  name: "groq",
  get model() { return groqModel(); },
  pricing: { input: 0.15, output: 0.6 },
  timeoutMs: 25_000,
  configured: () => Boolean(process.env.GROQ_API_KEY),
  async complete(req) {
    // The model gets the allowlisted tools natively; its tool call is turned into our action JSON and
    // then validated by the engine like any other model output.
    const tools = Object.fromEntries((req.tools ?? []).map((t) => [t.key, tool({ description: t.description, inputSchema: jsonSchema(t.input_schema as object) })]));
    const r = await generateText({
      model: groqClient(), system: req.system.replace(JSON_FORMAT_RULE, NATIVE_FORMAT_RULE), messages: req.messages, tools, maxOutputTokens: req.maxTokens ?? 900,
      temperature: 0.1, maxRetries: 0, abortSignal: req.signal, providerOptions: { groq: { reasoningEffort: "low" } },
    });
    const call = r.toolCalls[0];
    const raw = r.text.trim();
    const text = call
      ? JSON.stringify({ type: "tool", tool: call.toolName, args: call.input })
      : parseAction(raw).ok ? raw : raw ? JSON.stringify({ type: "final", answer: raw }) : "";
    const prompt = req.system + req.messages.map((m) => m.content).join("\n");
    return { text, tokensIn: r.usage.inputTokens ?? estimateTokens(prompt), tokensOut: r.usage.outputTokens ?? estimateTokens(r.text) };
  },
  async *stream(req) {
    const r = streamText({
      model: groqClient(), system: req.system, messages: req.messages, maxOutputTokens: req.maxTokens ?? 900, temperature: 0.3,
      maxRetries: 1, abortSignal: req.signal, providerOptions: { groq: { reasoningEffort: "low" } },
    });
    for await (const t of r.textStream) yield t;
  },
};

export const mockProvider: ModelProvider = {
  name: "mock",
  model: "mock-planner-1",
  pricing: { input: 0.5, output: 1.5 },
  timeoutMs: 3_000,
  configured: () => true,
  async complete(req) {
    const text = mockComplete(req.system, req.messages);
    return { text, tokensIn: estimateTokens(req.system + req.messages.map((m) => m.content).join("\n")), tokensOut: estimateTokens(text) };
  },
  async *stream(req) {
    const { text } = await this.complete(req);
    for (const word of text.split(/(?<= )/)) {
      await new Promise((r) => setTimeout(r, 15));
      yield word;
    }
  },
};

/** Registry; tests swap entries to simulate outages and misbehaving models. */
export const providers: Record<"groq" | "mock", ModelProvider> = { groq: groqProvider, mock: mockProvider };

export type GatewayResult = Completion & {
  provider: string;
  model: string;
  costUsd: number;
  latencyMs: number;
  attempts: number;
  fallbackFrom: string | null;
  errors: string[];
};

export const costOf = (p: ModelProvider, tokensIn: number, tokensOut: number) =>
  Math.round(((tokensIn * p.pricing.input + tokensOut * p.pricing.output) / 1e6) * 1e6) / 1e6;

async function recordHealth(name: string, ok: boolean, latencyMs: number, error?: string) {
  await pool.query(
    `INSERT INTO provider_health (provider, calls, failures, consecutive_failures, last_ok_at, last_error_at, last_error, avg_latency_ms)
     VALUES ($1, 1, $2::int, $2::int, CASE WHEN $2 = 0 THEN now() END, CASE WHEN $2 = 1 THEN now() END, $3, $4)
     ON CONFLICT (provider) DO UPDATE SET
       calls = provider_health.calls + 1,
       failures = provider_health.failures + $2::int,
       consecutive_failures = CASE WHEN $2 = 0 THEN 0 ELSE provider_health.consecutive_failures + 1 END,
       last_ok_at = CASE WHEN $2 = 0 THEN now() ELSE provider_health.last_ok_at END,
       last_error_at = CASE WHEN $2 = 1 THEN now() ELSE provider_health.last_error_at END,
       last_error = CASE WHEN $2 = 1 THEN $3 ELSE provider_health.last_error END,
       avg_latency_ms = CASE WHEN $2 = 0 THEN (provider_health.avg_latency_ms * 4 + $4) / 5 ELSE provider_health.avg_latency_ms END`,
    [name, ok ? 0 : 1, error?.slice(0, 200) ?? null, Math.round(latencyMs)],
  );
}

/** Order to try: the agent's preferred provider first, then the mock as a safe fallback. */
export function providerOrder(preferred: string): ModelProvider[] {
  if (preferred === "groq" && providers.groq.configured()) return [providers.groq, providers.mock];
  return [providers.mock];
}

/**
 * Calls the preferred provider with a per-attempt timeout and bounded retries, then falls back to the
 * next provider. Model calls have no side effects, so retrying them is safe. Every call updates provider
 * health; the error messages returned are generic (no vendor details or keys).
 */
export async function complete(preferred: string, req: CompletionRequest): Promise<GatewayResult> {
  const order = providerOrder(preferred);
  const outages = new Set((await query<{ provider: string }>("SELECT provider FROM provider_health WHERE forced_outage")).map((r) => r.provider));
  const errors: string[] = [];
  let attempts = 0;
  for (const p of order) {
    const started = Date.now();
    if (outages.has(p.name)) {
      errors.push(`${p.name}: unavailable (simulated outage)`);
      await recordHealth(p.name, false, 0, "simulated outage");
      continue;
    }
    try {
      const r = await withRetry(
        (n) => { attempts++; void n; return p.complete({ ...req, signal: AbortSignal.timeout(p.timeoutMs) }); },
        { attempts: 2, timeoutMs: p.timeoutMs + 500, baseDelayMs: 250 },
      );
      const latencyMs = Date.now() - started;
      await recordHealth(p.name, true, latencyMs);
      return { ...r, provider: p.name, model: p.model, costUsd: costOf(p, r.tokensIn, r.tokensOut), latencyMs, attempts, fallbackFrom: p === order[0] ? null : order[0].name, errors };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log("warn", "provider call failed", { provider: p.name, error: msg.slice(0, 200) });
      errors.push(`${p.name}: ${/timed out|timeout|abort/i.test(msg) ? "timed out" : "request failed"}`);
      await recordHealth(p.name, false, Date.now() - started, msg);
    }
  }
  throw new AppError(503, "PROVIDER_UNAVAILABLE", "All model providers are unavailable right now", { errors });
}

/** Streaming variant used by the prompt playground; falls back the same way before the first token. */
export async function stream(preferred: string, req: CompletionRequest): Promise<{ provider: ModelProvider; tokens: AsyncIterable<string> }> {
  const outages = new Set((await query<{ provider: string }>("SELECT provider FROM provider_health WHERE forced_outage")).map((r) => r.provider));
  for (const p of providerOrder(preferred)) {
    if (outages.has(p.name)) continue;
    const it = p.stream({ ...req, signal: AbortSignal.timeout(p.timeoutMs * 2) })[Symbol.asyncIterator]();
    try {
      const first = await it.next();
      async function* rest() {
        if (!first.done) yield first.value;
        for (let n = await it.next(); !n.done; n = await it.next()) yield n.value;
      }
      return { provider: p, tokens: rest() };
    } catch (e) {
      await recordHealth(p.name, false, 0, e instanceof Error ? e.message : String(e));
    }
  }
  throw new AppError(503, "PROVIDER_UNAVAILABLE", "All model providers are unavailable right now");
}

export async function providerHealth() {
  const rows = await query<{ provider: string; forced_outage: boolean; consecutive_failures: number; [k: string]: unknown }>(
    "SELECT provider, forced_outage, calls, failures, consecutive_failures, last_ok_at, last_error_at, last_error, avg_latency_ms FROM provider_health ORDER BY provider",
  );
  return rows.map((r) => {
    const p = providers[r.provider as "groq" | "mock"];
    const configured = p?.configured() ?? false;
    const status = r.forced_outage || !configured ? "down" : r.consecutive_failures >= 3 ? "degraded" : "up";
    return { ...r, model: p?.model, configured, status, pricing: p?.pricing };
  });
}
