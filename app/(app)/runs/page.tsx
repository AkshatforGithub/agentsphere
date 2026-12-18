"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { api, newKey, useData, useMe } from "@/components/api";
import { ErrorBox, Field, Loading, PageHeader, Section } from "@/components/ui";
import { RunsTable, type RunRow } from "@/components/runs-table";
import { can } from "@/lib/permissions";

type Agent = { id: number; name: string; published_version: number | null };

const EXAMPLES = [
  "My email is jane@northwind.test. Can I get a refund after 30 days? Please send me a written confirmation by email.",
  "Checkout is broken for li@contoso.test, this is urgent — please escalate.",
  "What is 1250 * 0.18 + 99?",
  "What's the weather in London?",
];

function RunsInner() {
  const me = useMe();
  const router = useRouter();
  const sp = useSearchParams();
  const agentParam = sp.get("agent");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const agents = useData<Agent[]>("/api/agents");
  const runs = useData<{ items: RunRow[]; pages: number; total: number }>(`/api/runs?page=${page}&limit=20${status ? `&status=${status}` : ""}${agentParam ? `&agent=${agentParam}` : ""}`);
  const [agentId, setAgentId] = useState<string>(agentParam ?? "");
  const [input, setInput] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = (agents.data ?? []).filter((a) => a.published_version);
  const chosen = agentId || String(live[0]?.id ?? "");

  async function start(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ id: number }>("/api/runs", { method: "POST", json: { agent_id: Number(chosen), input }, idempotencyKey: newKey() });
      router.push(`/runs/${r.id}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Runs" sub="Every run is bounded by steps, time and cost, and leaves a full trace." />
      {me && can(me, "runs.create") && (
        <Section title="Start a run">
          <form onSubmit={start} className="grid gap-3 p-4 md:grid-cols-[220px_1fr]">
            <Field label="Agent">
              <select className="input" value={chosen} onChange={(e) => setAgentId(e.target.value)}>
                {live.map((a) => <option key={a.id} value={a.id}>{a.name} (v{a.published_version})</option>)}
              </select>
            </Field>
            <Field label="Task">
              <textarea className="input min-h-20" required maxLength={4000} value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask the agent something…" />
            </Field>
            <div className="flex flex-wrap gap-1.5 md:col-start-2">
              {EXAMPLES.map((x) => <button type="button" key={x} className="rounded-full border border-line px-2.5 py-0.5 text-xs text-muted hover:border-accent hover:text-accent" onClick={() => setInput(x)}>{x.length > 48 ? x.slice(0, 48) + "…" : x}</button>)}
            </div>
            <div className="flex items-center gap-3 md:col-start-2">
              <button className="btn-primary" disabled={busy || !chosen || !input.trim()}>{busy ? "Starting…" : "Run"}</button>
              <ErrorBox error={err} />
            </div>
          </form>
        </Section>
      )}
      <Section title={`History${runs.data ? ` (${runs.data.total})` : ""}`} actions={
        <select className="input w-44 py-1 text-xs" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Filter by status">
          <option value="">All statuses</option>
          {["running", "awaiting_approval", "succeeded", "failed", "cancelled"].map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
        </select>
      }>
        <ErrorBox error={runs.error} />
        {runs.loading ? <Loading /> : <RunsTable runs={runs.data?.items ?? []} />}
        {runs.data && runs.data.pages > 1 && (
          <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2 text-xs">
            <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="mono">{page}/{runs.data.pages}</span>
            <button className="btn btn-sm" disabled={page >= runs.data.pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </Section>
    </div>
  );
}

export default function Runs() {
  return <Suspense fallback={<Loading />}><RunsInner /></Suspense>;
}
