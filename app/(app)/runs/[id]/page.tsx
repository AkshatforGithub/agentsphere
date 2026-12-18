"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useRef, useState } from "react";
import { api, getUser, num, tenantQuery, usd, useMe, when } from "@/components/api";
import { Badge, ErrorBox, Json, Loading, PageHeader, Section } from "@/components/ui";
import { can } from "@/lib/permissions";

type Step = { ord: number; kind: string; name: string; status: string; input: unknown; output: unknown; provider: string | null; tokens_in: number; tokens_out: number; cost_usd: number; latency_ms: number | null; created_at: string };
type Run = {
  id: number; agent_id: number; agent: string; provider: string; prompt_version: number; input: string; status: string; step_count: number; max_steps: number;
  cost_usd: number; max_cost_usd: number; tokens_in: number; tokens_out: number; output: string | null; error_code: string | null; error: string | null;
  via: string; created_by: string; created_at: string; finished_at: string | null; workflow_run_id: number | null;
  steps: Step[]; approvals: { id: number; summary: string; status: string; requested_by: string; decided_by: string | null; note: string | null }[];
};

const DONE = ["succeeded", "failed", "cancelled"];

const KIND_ICON: Record<string, string> = { model: "◆", tool: "⚙", approval: "⏸", guard: "⛨", final: "✓", error: "✕" };

/** Live trace over server-sent events (read with fetch so the demo-user header can be sent). */
function useRun(id: string) {
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const lastOrd = useRef(0);

  const load = useCallback(async () => {
    const r = await api<Run>(tenantQuery(`/api/runs/${id}`));
    lastOrd.current = r.steps.at(-1)?.ord ?? 0;
    setRun(r);
    return r;
  }, [id]);

  useEffect(() => {
    let stop = false;
    const ctrl = new AbortController();
    (async () => {
      try {
        const r = await load();
        if (DONE.includes(r.status)) return;
        while (!stop) {
          const res = await fetch(tenantQuery(`/api/runs/${id}/events?after=${lastOrd.current}`), { headers: { "x-demo-user": getUser()?.id ?? "" }, signal: ctrl.signal });
          if (!res.body) break;
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          let status = "running";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const parts = buf.split("\n\n");
            buf = parts.pop() ?? "";
            for (const p of parts) {
              const ev = p.match(/^event: (\w+)/m)?.[1];
              const data = JSON.parse(p.match(/^data: (.*)$/m)?.[1] ?? "null");
              if (ev === "step") {
                lastOrd.current = data.ord;
                setRun((r) => (r && !r.steps.some((s) => s.ord === data.ord) ? { ...r, steps: [...r.steps, data] } : r));
              }
              if (ev === "status") {
                // a status change (e.g. approval decided) can update earlier steps and approvals too
                if (status !== "running" || data.status !== "running") void load().catch(() => {});
                status = data.status;
                setRun((r) => (r ? { ...r, ...data } : r));
              }
            }
          }
          if (DONE.includes(status)) break;
        }
        if (!stop) await load();
      } catch (e) {
        if (!stop && (e as Error).name !== "AbortError") setError((e as Error).message);
      }
    })();
    return () => { stop = true; ctrl.abort(); };
  }, [id, load, tick]);

  return { run, error, refresh: () => setTick((t) => t + 1) };
}

export default function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const me = useMe();
  const { run, error, refresh } = useRun(id);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState("");

  async function act(fn: () => Promise<unknown>) {
    setErr(null);
    try { await fn(); setTimeout(refresh, 400); } catch (e) { setErr((e as Error).message); }
  }

  if (error) return <ErrorBox error={error} />;
  if (!run || !me) return <Loading />;
  const pending = run.approvals.find((a) => a.status === "pending");
  const canDecide = pending && can(me, "approvals.decide") && pending.requested_by !== me.id;
  const retryable = run.status === "failed" && ["PROVIDER_UNAVAILABLE", "TIMEOUT", "INTERNAL"].includes(run.error_code ?? "");

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Run #${run.id}`}
        sub={<><Link href={`/agents/${run.agent_id}`} className="text-accent hover:underline">{run.agent}</Link> · prompt v{run.prompt_version} · {run.via === "api_key" ? "API key" : run.created_by} · {when(run.created_at)}{run.workflow_run_id && ` · workflow run #${run.workflow_run_id}`}</>}
        actions={<>
          {["running", "awaiting_approval"].includes(run.status) && can(me, "runs.cancel") && <button className="btn-danger" onClick={() => act(() => api(`/api/runs/${run.id}/cancel`, { method: "POST" }))}>Cancel run</button>}
          {retryable && (can(me, "runs.cancel") || can(me, "ops.manage")) && <button className="btn" onClick={() => act(() => api(tenantQuery(`/api/runs/${run.id}/retry`), { method: "POST" }))}>Retry</button>}
        </>}
      />
      <ErrorBox error={err} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="card px-4 py-3"><div className="text-xs text-muted">Status</div><div className="mt-1"><Badge>{run.status}</Badge> {run.error_code && <span className="mono text-bad">{run.error_code}</span>}</div></div>
        <div className="card px-4 py-3"><div className="text-xs text-muted">Model steps</div><div className="mono mt-1 text-lg">{run.step_count} / {run.max_steps}</div></div>
        <div className="card px-4 py-3"><div className="text-xs text-muted">Cost</div><div className="mono mt-1 text-lg">{usd(run.cost_usd, 5)}</div><div className="text-[11px] text-muted">cap {usd(run.max_cost_usd, 3)}</div></div>
        <div className="card px-4 py-3"><div className="text-xs text-muted">Tokens</div><div className="mono mt-1 text-lg">{num(run.tokens_in + run.tokens_out)}</div><div className="text-[11px] text-muted">{num(run.tokens_in)} in · {num(run.tokens_out)} out</div></div>
      </div>

      <Section title="Task"><p className="p-4 text-sm whitespace-pre-wrap">{run.input}</p></Section>

      {pending && (
        <div className="card border-amber-300 bg-amber-50 p-4">
          <div className="text-sm font-medium">Waiting for approval</div>
          <p className="mono mt-1 break-words text-sm">{pending.summary}</p>
          {canDecide ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <input className="input max-w-xs bg-white" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Decision note" />
              <button className="btn-primary" onClick={() => act(() => api(`/api/approvals/${pending.id}`, { method: "POST", json: { decision: "approve", note } }))}>Approve</button>
              <button className="btn-danger" onClick={() => act(() => api(`/api/approvals/${pending.id}`, { method: "POST", json: { decision: "reject", note } }))}>Reject</button>
            </div>
          ) : <p className="mt-2 text-xs text-muted">{pending.requested_by === me.id ? "Someone other than the person who started the run must approve." : "An operator or owner can approve this."}</p>}
        </div>
      )}

      <Section title="Trace" actions={run.status === "running" && <span className="flex items-center gap-1.5 text-xs text-accent"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />live</span>}>
        <ol className="divide-y divide-line">
          {run.steps.map((s) => (
            <li key={s.ord} className="px-4 py-2.5">
              <details>
                <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="mono w-6 text-faint">{String(s.ord).padStart(2, "0")}</span>
                  <span aria-hidden className={`w-4 text-center ${s.status === "ok" ? "text-ink" : s.status === "waiting" ? "text-warn" : "text-bad"}`}>{KIND_ICON[s.kind] ?? "·"}</span>
                  <span className="mono text-muted">{s.kind}</span>
                  <span className="font-medium">{s.name}</span>
                  <Badge>{s.status}</Badge>
                  <span className="mono ml-auto text-muted">
                    {s.provider && <span className="mr-3">{s.provider}</span>}
                    {s.tokens_in + s.tokens_out > 0 && <span className="mr-3">{s.tokens_in + s.tokens_out} tok</span>}
                    {s.latency_ms !== null && <span>{s.latency_ms} ms</span>}
                  </span>
                </summary>
                <div className="mt-2 grid gap-2 pl-9 md:grid-cols-2">
                  {s.input !== null && <div><div className="label">Input</div><Json value={s.input} /></div>}
                  {s.output !== null && <div><div className="label">Output</div><Json value={s.output} /></div>}
                </div>
              </details>
            </li>
          ))}
          {run.status === "running" && <li className="px-4 py-2.5 text-sm text-muted">Working…</li>}
        </ol>
      </Section>

      {(run.output || run.error) && (
        <Section title={run.output ? "Answer" : "Stopped"}>
          <p className={`p-4 text-sm whitespace-pre-wrap ${run.output ? "" : "text-bad"}`}>{run.output ?? run.error}</p>
        </Section>
      )}
    </div>
  );
}
