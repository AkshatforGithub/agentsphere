"use client";

import Link from "next/link";
import { useState } from "react";
import { api, useData, useMe, when } from "@/components/api";
import { Badge, Empty, ErrorBox, Json, Loading, PageHeader, Section } from "@/components/ui";
import { can } from "@/lib/permissions";

type Approval = { id: number; kind: string; summary: string; status: string; requested_by: string; decided_by: string | null; decided_at: string | null; note: string | null; created_at: string; run_id: number | null; workflow_run_id: number | null; args: unknown; tool: string | null; tool_name: string | null; agent: string | null; run_input: string | null };

export default function Approvals() {
  const me = useMe();
  const [status, setStatus] = useState("pending");
  const { data, error, loading, reload } = useData<Approval[]>(`/api/approvals?status=${status}`);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  async function decide(id: number, decision: "approve" | "reject") {
    setBusy(id);
    setErr(null);
    try { await api(`/api/approvals/${id}`, { method: "POST", json: { decision, note: notes[id] ?? "" } }); reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Approvals" sub="Side-effect tool calls and workflow gates wait here. The person who started a run can't approve its actions."
        actions={<div className="flex rounded-md border border-line-strong p-0.5 text-sm" role="tablist">
          {["pending", "approved", "rejected", "all"].map((s) => <button key={s} role="tab" aria-selected={status === s} onClick={() => setStatus(s)} className={`rounded px-2.5 py-1 ${status === s ? "bg-accent-soft font-medium text-accent" : "text-muted"}`}>{s}</button>)}
        </div>} />
      <ErrorBox error={error || err} />
      {loading ? <Loading /> : !data?.length ? <Section><Empty>No {status === "all" ? "" : status} approvals.</Empty></Section> : (
        <div className="space-y-3">
          {data.map((a) => {
            const mine = a.requested_by === me?.id;
            return (
              <Section key={a.id} title={<span className="flex flex-wrap items-center gap-2"><Badge>{a.status}</Badge><span>{a.kind === "tool_action" ? a.tool_name : "Workflow gate"}</span>{a.agent && <span className="text-xs font-normal text-muted">via {a.agent}</span>}</span>}
                actions={<span className="text-xs text-muted">{when(a.created_at)}</span>}>
                <div className="grid gap-3 p-4 md:grid-cols-2">
                  <div className="space-y-2 text-sm">
                    {a.run_input && <p><span className="text-muted">Task: </span>{a.run_input}</p>}
                    <p className="text-muted">Requested by <span className="mono text-ink">{a.requested_by}</span>
                      {a.run_id && <> · <Link href={`/runs/${a.run_id}`} className="text-accent hover:underline">run #{a.run_id}</Link></>}
                      {a.workflow_run_id && <> · <Link href="/workflows" className="text-accent hover:underline">workflow run #{a.workflow_run_id}</Link></>}
                    </p>
                    {a.decided_by && <p className="text-muted">{a.status} by <span className="mono text-ink">{a.decided_by}</span> {when(a.decided_at)}{a.note && ` — ${a.note}`}</p>}
                  </div>
                  <div>{a.args ? <Json value={a.args} /> : <p className="mono text-sm break-words">{a.summary}</p>}</div>
                </div>
                {a.status === "pending" && me && can(me, "approvals.decide") && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
                    {mine ? <span className="text-xs text-muted">You started this run, so someone else must decide.</span> : <>
                      <input className="input max-w-xs" placeholder="Note (optional)" value={notes[a.id] ?? ""} onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })} aria-label="Decision note" />
                      <button className="btn-primary" disabled={busy === a.id} onClick={() => decide(a.id, "approve")}>Approve</button>
                      <button className="btn-danger" disabled={busy === a.id} onClick={() => decide(a.id, "reject")}>Reject</button>
                    </>}
                  </div>
                )}
              </Section>
            );
          })}
        </div>
      )}
    </div>
  );
}
