"use client";

import { useState } from "react";
import { useData, when } from "@/components/api";
import { Badge, ErrorBox, Json, Loading, PageHeader, Section } from "@/components/ui";

type Entry = { id: number; actor: string | null; action: string; entity_type: string; entity_id: string; before: unknown; after: unknown; request_id: string | null; at: string };
type Event = { id: number; run_id: number | null; kind: string; detail: unknown; created_at: string };
type Paged<T> = { items: T[]; page: number; pages: number; total: number };

export default function Audit() {
  const [tab, setTab] = useState<"audit" | "security">("audit");
  const [page, setPage] = useState(1);
  const audit = useData<Paged<Entry>>(tab === "audit" ? `/api/audit?page=${page}&limit=25` : null);
  const sec = useData<Paged<Event>>(tab === "security" ? `/api/security-events?page=${page}&limit=25` : null);
  const cur = tab === "audit" ? audit : sec;

  return (
    <div className="space-y-6">
      <PageHeader title="Audit" sub="Every change is recorded with the actor and request id. Security events record blocked or suspicious behavior."
        actions={<div className="flex rounded-md border border-line-strong p-0.5 text-sm" role="tablist">
          {(["audit", "security"] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setPage(1); }} className={`rounded px-2.5 py-1 ${tab === t ? "bg-accent-soft font-medium text-accent" : "text-muted"}`}>{t === "audit" ? "Audit log" : "Security events"}</button>)}
        </div>} />
      <ErrorBox error={cur.error} />
      <Section title={`${tab === "audit" ? "Audit log" : "Security events"}${cur.data ? ` (${cur.data.total})` : ""}`}>
        {cur.loading ? <Loading /> : (
          <ul className="divide-y divide-line">
            {tab === "audit" && audit.data?.items.map((e) => (
              <li key={e.id} className="px-4 py-2 text-sm">
                <details>
                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3">
                    <span className="mono w-28 text-muted">{when(e.at)}</span>
                    <span className="mono">{e.actor ?? "system"}</span>
                    <span className="font-medium">{e.action}</span>
                    <span className="mono text-muted">{e.entity_type} {e.entity_id}</span>
                  </summary>
                  <div className="mt-2 grid gap-2 md:grid-cols-2">
                    {e.before !== null && <div><div className="label">Before</div><Json value={e.before} /></div>}
                    {e.after !== null && <div><div className="label">After</div><Json value={e.after} /></div>}
                    {e.request_id && <div className="mono text-faint md:col-span-2">request {e.request_id}</div>}
                  </div>
                </details>
              </li>
            ))}
            {tab === "security" && sec.data?.items.map((e) => (
              <li key={e.id} className="flex flex-wrap items-start gap-3 px-4 py-2 text-sm">
                <span className="mono w-28 text-muted">{when(e.created_at)}</span>
                <Badge tone={e.kind === "cross_tenant" || e.kind === "invalid_key" ? "bad" : "warn"}>{e.kind}</Badge>
                {e.run_id && <a href={`/runs/${e.run_id}`} className="mono text-accent hover:underline">run #{e.run_id}</a>}
                <span className="mono min-w-0 flex-1 break-all text-muted">{JSON.stringify(e.detail)}</span>
              </li>
            ))}
            {cur.data && !cur.data.items.length && <li className="px-4 py-3 text-sm text-muted">Nothing recorded.</li>}
          </ul>
        )}
        {cur.data && cur.data.pages > 1 && (
          <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2 text-xs">
            <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="mono">{page}/{cur.data.pages}</span>
            <button className="btn btn-sm" disabled={page >= cur.data.pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </Section>
    </div>
  );
}
