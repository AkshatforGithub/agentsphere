"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, useData, useMe, usd } from "@/components/api";
import { Badge, ErrorBox, Field, Loading, PageHeader, Section } from "@/components/ui";
import { can } from "@/lib/permissions";

type Agent = { id: number; name: string; description: string; provider: string; max_steps: number; max_cost_usd: number; published_version: number | null; latest_version: number; in_review: number; runs: number; tools: string[] | null };

export default function Agents() {
  const me = useMe();
  const router = useRouter();
  const { data, error, loading } = useData<Agent[]>("/api/agents");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", description: "", provider: "groq", system_prompt: "" });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ id: number }>("/api/agents", { method: "POST", json: form });
      router.push(`/agents/${r.id}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Agents" sub="Each agent runs its published prompt with an explicit tool allowlist and knowledge sources."
        actions={me && can(me, "agents.edit") && <button className="btn-primary" onClick={() => setOpen(!open)}>{open ? "Close" : "New agent"}</button>} />
      <ErrorBox error={error} />
      {open && (
        <Section title="New agent">
          <form onSubmit={create} className="grid gap-3 p-4 md:grid-cols-2">
            <Field label="Name"><input className="input" required minLength={2} maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Model provider">
              <select className="input" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })}>
                <option value="groq">Groq (falls back to mock)</option><option value="mock">Mock planner</option>
              </select>
            </Field>
            <div className="md:col-span-2"><Field label="Description"><input className="input" maxLength={300} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field></div>
            <div className="md:col-span-2"><Field label="System prompt (saved as v1 draft)" hint="It goes live only after an owner reviews and publishes it.">
              <textarea className="input min-h-28" required minLength={10} value={form.system_prompt} onChange={(e) => setForm({ ...form, system_prompt: e.target.value })} />
            </Field></div>
            <div className="md:col-span-2 flex items-center gap-3"><button className="btn-primary" disabled={busy}>{busy ? "Creating…" : "Create agent"}</button><ErrorBox error={err} /></div>
          </form>
        </Section>
      )}
      {loading ? <Loading /> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {(data ?? []).map((a) => (
            <Link key={a.id} href={`/agents/${a.id}`} className="card block p-4 transition-colors hover:border-accent">
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-semibold">{a.name}</h2>
                {a.published_version ? <Badge tone="ok">{`v${a.published_version} live`}</Badge> : <Badge tone="neutral">unpublished</Badge>}
              </div>
              <p className="mt-1 line-clamp-2 text-sm text-muted">{a.description || "No description"}</p>
              <div className="mt-3 flex flex-wrap gap-1">
                {(a.tools ?? []).map((t) => <span key={t} className="mono rounded border border-line px-1.5 text-muted">{t}</span>)}
              </div>
              <div className="mono mt-3 flex gap-3 text-muted">
                <span>{a.provider}</span><span>≤{a.max_steps} steps</span><span>≤{usd(a.max_cost_usd, 2)}</span><span>{a.runs} runs</span>
                {a.in_review > 0 && <span className="text-accent">review pending</span>}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
