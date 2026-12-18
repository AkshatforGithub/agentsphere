"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { api, getUser, useData, useMe, usd, when } from "@/components/api";
import { Badge, ErrorBox, Field, Loading, Notice, PageHeader, Section } from "@/components/ui";
import { can } from "@/lib/permissions";

type Prompt = { id: number; version: number; system_prompt: string; notes: string; status: string; created_by: string; reviewed_by: string | null; review_note: string | null; created_at: string; published_at: string | null };
type Agent = {
  id: number; name: string; description: string; provider: string; max_steps: number; max_cost_usd: number; timeout_s: number; published_version: number | null;
  prompts: Prompt[];
  tools: { id: number; key: string; name: string; side_effect: boolean; requires_approval: boolean; enabled: boolean; allowed: boolean }[];
  sources: { id: number; name: string; attached: boolean; documents: number }[];
  releases: { id: number; tag: string; prompt_version: number; tool_versions: Record<string, number>; notes: string; created_by: string; created_at: string }[];
};
type Diff = { lines: { op: "same" | "add" | "del"; text: string }[] };

export default function AgentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const me = useMe();
  const { data: a, error, reload } = useData<Agent>(`/api/agents/${id}`);
  const [sel, setSel] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const prompt = a?.prompts.find((p) => p.version === sel) ?? a?.prompts[0];

  async function act(fn: () => Promise<unknown>, ok: string) {
    setErr(null);
    setMsg(null);
    try { await fn(); setMsg(ok); reload(); } catch (e) { setErr((e as Error).message); }
  }

  if (error) return <ErrorBox error={error} />;
  if (!a || !me || !prompt) return <Loading />;
  const openDraft = a.prompts.find((p) => p.status === "draft" || p.status === "in_review");

  return (
    <div className="space-y-6">
      <PageHeader
        title={a.name}
        sub={<>{a.description} · <span className="mono">{a.provider}</span> · {a.published_version ? `v${a.published_version} is live` : "no published prompt yet"}</>}
        actions={<>{can(me, "runs.create") && a.published_version && <Link className="btn-primary" href={`/runs?agent=${a.id}`}>Run agent</Link>}</>}
      />
      {msg && <Notice>{msg}</Notice>}
      <ErrorBox error={err} />

      <div className="grid gap-6 xl:grid-cols-[220px_1fr]">
        <Section title="Prompt versions">
          <ul className="divide-y divide-line">
            {a.prompts.map((p) => (
              <li key={p.id}>
                <button onClick={() => setSel(p.version)} className={`flex w-full items-center justify-between gap-2 px-4 py-2 text-left text-sm ${prompt.version === p.version ? "bg-accent-soft" : "hover:bg-panel"}`}>
                  <span><span className="mono">v{p.version}</span> <span className="text-xs text-muted">{p.created_by}</span></span>
                  <Badge>{p.status}</Badge>
                </button>
              </li>
            ))}
          </ul>
          {can(me, "prompts.edit") && !openDraft && (
            <div className="border-t border-line p-3">
              <button className="btn btn-sm w-full" onClick={() => act(() => api(`/api/agents/${a.id}/prompts`, { method: "POST", json: { system_prompt: prompt.system_prompt, notes: `Based on v${prompt.version}` } }), "New draft created")}>
                New draft from v{prompt.version}
              </button>
            </div>
          )}
        </Section>

        <PromptPanel key={`${prompt.id}-${prompt.status}`} agent={a} prompt={prompt} act={act} />
      </div>

      <Playground agent={a} prompt={prompt} />

      <div className="grid gap-6 lg:grid-cols-2">
        <Allowlist title="Tool allowlist" note="The engine refuses any tool not checked here, whatever the model asks for."
          items={a.tools.map((t) => ({ id: t.id, label: t.name, sub: t.key + (t.requires_approval ? " · needs approval" : t.side_effect ? " · side effect" : ""), on: t.allowed }))}
          editable={can(me, "agents.edit")} onSave={(ids) => act(() => api(`/api/agents/${a.id}/tools`, { method: "PUT", json: { ids } }), "Tool allowlist saved")} />
        <Allowlist title="Knowledge sources" note="Retrieval only searches these sources, always inside your workspace."
          items={a.sources.map((s) => ({ id: s.id, label: s.name, sub: `${s.documents} documents`, on: s.attached }))}
          editable={can(me, "agents.edit")} onSave={(ids) => act(() => api(`/api/agents/${a.id}/sources`, { method: "PUT", json: { ids } }), "Knowledge sources saved")} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Settings agent={a} editable={can(me, "agents.edit")} onSave={(v) => act(() => api(`/api/agents/${a.id}`, { method: "PATCH", json: v }), "Settings saved")} />
        <Releases agent={a} canCut={can(me, "prompts.review")} onCut={(tag, notes) => act(() => api(`/api/agents/${a.id}/releases`, { method: "POST", json: { tag, notes } }), `Release ${tag} created`)} />
      </div>
    </div>
  );
}

function PromptPanel({ agent, prompt, act }: { agent: Agent; prompt: Prompt; act: (fn: () => Promise<unknown>, ok: string) => Promise<void> }) {
  const me = getUser()!;
  const [text, setText] = useState(prompt.system_prompt);
  const [notes, setNotes] = useState(prompt.notes);
  const [note, setNote] = useState("");
  const [diff, setDiff] = useState<Diff | null>(null);
  const editable = prompt.status === "draft" && can(me, "prompts.edit");
  const reviewable = prompt.status === "in_review" && can(me, "prompts.review") && prompt.created_by !== me.id;
  const base = agent.published_version && agent.published_version !== prompt.version ? agent.published_version : prompt.version > 1 ? prompt.version - 1 : null;

  useEffect(() => {
    if (!base) return;
    api<Diff>(`/api/agents/${agent.id}/diff?from=${base}&to=${prompt.version}`).then(setDiff).catch(() => setDiff(null));
  }, [agent.id, base, prompt.version]);

  return (
    <Section title={<>Version <span className="mono">v{prompt.version}</span> <Badge>{prompt.status}</Badge></>}
      actions={<span className="text-xs text-muted">by {prompt.created_by}{prompt.reviewed_by && ` · reviewed by ${prompt.reviewed_by}`}</span>}>
      <div className="space-y-3 p-4">
        {editable ? (
          <>
            <textarea className="input mono min-h-40 leading-relaxed" value={text} onChange={(e) => setText(e.target.value)} aria-label="System prompt" />
            <input className="input" placeholder="What changed and why" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Change notes" />
            <div className="flex flex-wrap gap-2">
              <button className="btn" onClick={() => act(() => api(`/api/prompts/${prompt.id}`, { method: "PATCH", json: { system_prompt: text, notes } }), "Draft saved")}>Save draft</button>
              <button className="btn-primary" onClick={() => act(async () => { await api(`/api/prompts/${prompt.id}`, { method: "PATCH", json: { system_prompt: text, notes } }); await api(`/api/prompts/${prompt.id}/submit`, { method: "POST" }); }, "Submitted for review")}>Submit for review</button>
            </div>
          </>
        ) : (
          <pre className="mono max-h-72 overflow-auto rounded-md border border-line bg-panel p-3 leading-relaxed whitespace-pre-wrap">{prompt.system_prompt}</pre>
        )}
        {prompt.notes && !editable && <p className="text-sm text-muted">Notes: {prompt.notes}</p>}
        {prompt.review_note && <p className="text-sm text-muted">Review note: {prompt.review_note}</p>}

        {prompt.status === "in_review" && (
          reviewable ? (
            <div className="rounded-md border border-indigo-200 bg-accent-soft p-3">
              <p className="mb-2 text-sm font-medium">This change alters agent behavior. Review the diff, then publish or send back.</p>
              <input className="input mb-2" placeholder="Review note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Review note" />
              <div className="flex gap-2">
                <button className="btn-primary" onClick={() => act(() => api(`/api/prompts/${prompt.id}/review`, { method: "POST", json: { decision: "approve", note } }), `v${prompt.version} published`)}>Approve & publish</button>
                <button className="btn-danger" onClick={() => act(() => api(`/api/prompts/${prompt.id}/review`, { method: "POST", json: { decision: "reject", note } }), "Sent back")}>Reject</button>
              </div>
            </div>
          ) : <p className="text-sm text-muted">Waiting for an owner other than {prompt.created_by} to review.</p>
        )}

        {diff && base && (
          <div>
            <div className="mb-1 text-xs font-medium text-muted">Changes from v{base}</div>
            <div className="mono space-y-0.5 rounded-md border border-line p-2 leading-relaxed">
              {diff.lines.map((l, i) => (
                <div key={i} className={l.op === "add" ? "bg-green-50 text-ok" : l.op === "del" ? "bg-red-50 text-bad line-through" : "text-muted"}>
                  {l.op === "add" ? "+ " : l.op === "del" ? "− " : "  "}{l.text}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}

function Playground({ agent, prompt }: { agent: Agent; prompt: Prompt }) {
  const me = getUser()!;
  const [message, setMessage] = useState("How long do refunds take?");
  const [out, setOut] = useState("");
  const [meta, setMeta] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!can(me, "prompts.edit")) return null;

  async function run() {
    setBusy(true);
    setOut("");
    setErr(null);
    setMeta(null);
    try {
      const res = await fetch("/api/playground", { method: "POST", headers: { "content-type": "application/json", "x-demo-user": me.id }, body: JSON.stringify({ system_prompt: prompt.system_prompt, message, provider: agent.provider }) });
      if (!res.ok || !res.body) { const j = await res.json().catch(() => null); throw new Error(j?.error?.message ?? "Playground failed"); }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const p of parts) {
          const ev = p.match(/^event: (\w+)/m)?.[1];
          const data = JSON.parse(p.match(/^data: (.*)$/m)?.[1] ?? "null");
          if (ev === "token") setOut((o) => o + data);
          if (ev === "meta") setMeta(`${data.provider} · ${data.model}${data.flagged ? " · input flagged" : ""}`);
          if (ev === "error") setErr(data.message);
        }
      }
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Section title={<>Playground <span className="text-xs font-normal text-muted">streams a reply with v{prompt.version}; counts toward usage</span></>}>
      <div className="grid gap-3 p-4 md:grid-cols-[1fr_auto]">
        <input className="input" value={message} onChange={(e) => setMessage(e.target.value)} aria-label="Test message" onKeyDown={(e) => e.key === "Enter" && !busy && run()} />
        <button className="btn" disabled={busy || !message.trim()} onClick={run}>{busy ? "Streaming…" : "Send"}</button>
        {(out || meta) && (
          <div className="md:col-span-2">
            {meta && <div className="mono mb-1 text-muted">{meta}</div>}
            <p className="rounded-md bg-panel p-3 text-sm whitespace-pre-wrap">{out}{busy && <span className="animate-pulse">▍</span>}</p>
          </div>
        )}
        <div className="md:col-span-2"><ErrorBox error={err} /></div>
      </div>
    </Section>
  );
}

function Allowlist({ title, note, items, editable, onSave }: { title: string; note: string; items: { id: number; label: string; sub: string; on: boolean }[]; editable: boolean; onSave: (ids: number[]) => void }) {
  const [on, setOn] = useState(() => new Set(items.filter((i) => i.on).map((i) => i.id)));
  const dirty = items.some((i) => i.on !== on.has(i.id));
  return (
    <Section title={title} actions={editable && <button className="btn btn-sm" disabled={!dirty} onClick={() => onSave([...on])}>Save</button>}>
      <p className="border-b border-line px-4 py-2 text-xs text-muted">{note}</p>
      <ul className="divide-y divide-line">
        {items.map((i) => (
          <li key={i.id}>
            <label className="flex cursor-pointer items-center gap-3 px-4 py-2 text-sm">
              <input type="checkbox" className="accent-accent" disabled={!editable} checked={on.has(i.id)}
                onChange={(e) => { const n = new Set(on); if (e.target.checked) n.add(i.id); else n.delete(i.id); setOn(n); }} />
              <span className="flex-1">{i.label}<span className="mono block text-muted">{i.sub}</span></span>
            </label>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Settings({ agent, editable, onSave }: { agent: Agent; editable: boolean; onSave: (v: Record<string, unknown>) => void }) {
  const [v, setV] = useState({ provider: agent.provider, max_steps: agent.max_steps, max_cost_usd: agent.max_cost_usd, timeout_s: agent.timeout_s });
  return (
    <Section title="Execution limits" actions={editable && <button className="btn btn-sm" onClick={() => onSave(v)}>Save</button>}>
      <div className="grid grid-cols-2 gap-3 p-4">
        <Field label="Provider">
          <select className="input" disabled={!editable} value={v.provider} onChange={(e) => setV({ ...v, provider: e.target.value })}><option value="groq">groq</option><option value="mock">mock</option></select>
        </Field>
        <Field label="Max model steps"><input type="number" min={1} max={20} className="input mono" disabled={!editable} value={v.max_steps} onChange={(e) => setV({ ...v, max_steps: Number(e.target.value) })} /></Field>
        <Field label="Cost cap per run (USD)"><input type="number" step="0.001" min={0.001} className="input mono" disabled={!editable} value={v.max_cost_usd} onChange={(e) => setV({ ...v, max_cost_usd: Number(e.target.value) })} /></Field>
        <Field label="Time limit (seconds)"><input type="number" min={5} max={300} className="input mono" disabled={!editable} value={v.timeout_s} onChange={(e) => setV({ ...v, timeout_s: Number(e.target.value) })} /></Field>
      </div>
      <p className="px-4 pb-3 text-xs text-muted">Limits are capped by the workspace plan. Current cap: {usd(agent.max_cost_usd, 3)} and {agent.max_steps} steps.</p>
    </Section>
  );
}

function Releases({ agent, canCut, onCut }: { agent: Agent; canCut: boolean; onCut: (tag: string, notes: string) => void }) {
  const [tag, setTag] = useState("");
  const [notes, setNotes] = useState("");
  return (
    <Section title="Releases">
      {canCut && (
        <div className="flex flex-wrap gap-2 border-b border-line p-3">
          <input className="input mono w-28" placeholder="v1.2.0" value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Release tag" />
          <input className="input min-w-0 flex-1" placeholder="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Release notes" />
          <button className="btn" disabled={!tag} onClick={() => onCut(tag, notes)}>Cut release</button>
        </div>
      )}
      <ul className="divide-y divide-line">
        {agent.releases.map((r) => (
          <li key={r.id} className="px-4 py-2 text-sm">
            <div className="flex items-center justify-between"><span className="mono font-medium">{r.tag}</span><span className="text-xs text-muted">{when(r.created_at)} · {r.created_by}</span></div>
            <div className="mono text-muted">prompt v{r.prompt_version} · {Object.entries(r.tool_versions).map(([k, v]) => `${k}@${v}`).join(" ")}</div>
          </li>
        ))}
        {!agent.releases.length && <li className="px-4 py-3 text-sm text-muted">No releases yet.</li>}
      </ul>
    </Section>
  );
}
