"use client";

import Link from "next/link";
import { useState } from "react";
import { api, useData, useMe, when } from "@/components/api";
import { Badge, ErrorBox, Field, Loading, Notice, PageHeader, Section } from "@/components/ui";
import { can } from "@/lib/permissions";

type Step = { ord: number; kind: string; agent: string | null; tool: string | null; config: { label?: string; input_template?: string; args?: Record<string, string> } };
type WRun = { id: number; status: string; current_step: number; input: string; context: { outputs: { step: number; kind: string; output: string }[]; runs: Record<string, number> }; error: string | null; created_by: string; created_at: string };
type Workflow = { id: number; name: string; description: string; steps: Step[]; runs: WRun[] };
type Agent = { id: number; name: string; published_version: number | null };
type Tool = { id: number; key: string; name: string; requires_approval: boolean };
type Draft = { kind: "agent" | "approval" | "tool"; agent_id?: number; tool_id?: number; label: string; input_template?: string; args?: string };

const ICON: Record<string, string> = { agent: "◆", approval: "⏸", tool: "⚙" };

export default function Workflows() {
  const me = useMe();
  const { data, error, loading, reload } = useData<Workflow[]>("/api/workflows");
  const agents = useData<Agent[]>("/api/agents");
  const tools = useData<Tool[]>("/api/tools");
  const [inputs, setInputs] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [builder, setBuilder] = useState(false);
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<Draft[]>([{ kind: "agent", label: "", input_template: "{{input}}" }]);

  async function act(fn: () => Promise<unknown>, ok: string) {
    setErr(null);
    setMsg(null);
    try { await fn(); setMsg(ok); reload(); } catch (e) { setErr((e as Error).message); }
  }

  function save() {
    return act(async () => {
      const payload = steps.map((s) => {
        if (s.kind === "agent") return { kind: "agent", agent_id: s.agent_id ?? agents.data?.find((a) => a.published_version)?.id, label: s.label, input_template: s.input_template || "{{prev}}" };
        if (s.kind === "approval") return { kind: "approval", label: s.label || "Approval" };
        let args: unknown;
        try { args = JSON.parse(s.args || "{}"); } catch { throw new Error("Tool arguments must be JSON"); }
        return { kind: "tool", tool_id: s.tool_id ?? tools.data?.[0]?.id, label: s.label, args };
      });
      await api("/api/workflows", { method: "POST", json: { name, steps: payload } });
      setBuilder(false);
      setName("");
      setSteps([{ kind: "agent", label: "", input_template: "{{input}}" }]);
    }, "Workflow created");
  }

  const set = (i: number, patch: Partial<Draft>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <div className="space-y-6">
      <PageHeader title="Workflows" sub="Ordered steps: run an agent, wait for a person, or call a tool. Use {{input}} for the workflow input and {{prev}} for the previous step's output."
        actions={me && can(me, "workflows.edit") && <button className="btn-primary" onClick={() => setBuilder(!builder)}>{builder ? "Close" : "New workflow"}</button>} />
      {msg && <Notice>{msg}</Notice>}
      <ErrorBox error={error || err} />

      {builder && (
        <Section title="Workflow builder">
          <div className="space-y-3 p-4">
            <Field label="Name"><input className="input max-w-sm" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <ol className="space-y-2">
              {steps.map((s, i) => (
                <li key={i} className="card grid gap-2 p-3 md:grid-cols-[30px_120px_1fr_1fr_auto] md:items-center">
                  <span className="mono text-muted">{i + 1}.</span>
                  <select className="input" value={s.kind} onChange={(e) => set(i, { kind: e.target.value as Draft["kind"] })} aria-label="Step kind">
                    <option value="agent">Agent</option><option value="approval">Approval</option><option value="tool">Tool</option>
                  </select>
                  {s.kind === "agent" && <select className="input" value={s.agent_id ?? ""} onChange={(e) => set(i, { agent_id: Number(e.target.value) })} aria-label="Agent">
                    <option value="">Choose agent…</option>{(agents.data ?? []).filter((a) => a.published_version).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>}
                  {s.kind === "tool" && <select className="input" value={s.tool_id ?? ""} onChange={(e) => set(i, { tool_id: Number(e.target.value) })} aria-label="Tool">
                    <option value="">Choose tool…</option>{(tools.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}{t.requires_approval ? " (needs an approval step before it)" : ""}</option>)}
                  </select>}
                  {s.kind === "approval" && <input className="input" placeholder="What is being approved" value={s.label} onChange={(e) => set(i, { label: e.target.value })} aria-label="Approval label" />}
                  {s.kind === "agent" && <input className="input mono" placeholder="{{prev}}" value={s.input_template ?? ""} onChange={(e) => set(i, { input_template: e.target.value })} aria-label="Input template" />}
                  {s.kind === "tool" && <input className="input mono" placeholder='{"subject":"{{prev}}","priority":"high"}' value={s.args ?? ""} onChange={(e) => set(i, { args: e.target.value })} aria-label="Tool arguments JSON" />}
                  {s.kind === "approval" && <span />}
                  <button className="btn btn-sm" disabled={steps.length === 1} onClick={() => setSteps(steps.filter((_, j) => j !== i))}>Remove</button>
                </li>
              ))}
            </ol>
            <div className="flex gap-2">
              <button className="btn" disabled={steps.length >= 8} onClick={() => setSteps([...steps, { kind: "approval", label: "" }])}>Add step</button>
              <button className="btn-primary" disabled={name.trim().length < 2} onClick={save}>Save workflow</button>
            </div>
          </div>
        </Section>
      )}

      {loading ? <Loading /> : (data ?? []).map((w) => (
        <Section key={w.id} title={w.name}>
          {w.description && <p className="border-b border-line px-4 py-2 text-sm text-muted">{w.description}</p>}
          <ol className="flex flex-wrap items-center gap-2 px-4 py-3">
            {w.steps.map((s, i) => (
              <li key={s.ord} className="flex items-center gap-2">
                <span className="card flex items-center gap-2 px-3 py-1.5 text-sm">
                  <span aria-hidden className="text-accent">{ICON[s.kind]}</span>
                  <span>{s.config.label || (s.kind === "agent" ? s.agent : s.kind === "tool" ? s.tool : "Approval")}</span>
                  <span className="mono text-muted">{s.kind === "agent" ? s.agent : s.kind === "tool" ? s.tool : "human"}</span>
                </span>
                {i < w.steps.length - 1 && <span aria-hidden className="text-faint">→</span>}
              </li>
            ))}
          </ol>
          {me && can(me, "workflows.run") && (
            <form className="flex gap-2 border-t border-line px-4 py-3" onSubmit={(e) => { e.preventDefault(); act(() => api(`/api/workflows/${w.id}/runs`, { method: "POST", json: { input: inputs[w.id] } }), "Workflow started"); }}>
              <input className="input" placeholder="Workflow input" value={inputs[w.id] ?? ""} onChange={(e) => setInputs({ ...inputs, [w.id]: e.target.value })} aria-label="Workflow input" />
              <button className="btn-primary" disabled={!inputs[w.id]?.trim()}>Start</button>
            </form>
          )}
          {w.runs.length > 0 && (
            <div className="overflow-x-auto border-t border-line">
              <table className="table">
                <thead><tr><th>Run</th><th>Status</th><th>Step</th><th>Input</th><th className="hidden md:table-cell">Latest output</th><th>Started</th></tr></thead>
                <tbody>
                  {w.runs.map((r) => (
                    <tr key={r.id}>
                      <td className="mono">#{r.id}</td>
                      <td><Badge>{r.status}</Badge>{r.error && <div className="max-w-xs text-xs text-bad">{r.error}</div>}</td>
                      <td className="mono">{Math.min(r.current_step + 1, w.steps.length)}/{w.steps.length}
                        {Object.values(r.context.runs ?? {}).map((id) => <Link key={id} href={`/runs/${id}`} className="ml-1 text-accent hover:underline">run #{id}</Link>)}</td>
                      <td className="max-w-[14rem] truncate text-muted" title={r.input}>{r.input}</td>
                      <td className="hidden max-w-xs truncate text-muted md:table-cell">{r.context.outputs?.at(-1)?.output ?? "—"}</td>
                      <td className="whitespace-nowrap text-muted">{when(r.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="border-t border-line px-4 py-2 text-right"><button className="btn btn-sm" onClick={reload}>Refresh</button></div>
        </Section>
      ))}
    </div>
  );
}
