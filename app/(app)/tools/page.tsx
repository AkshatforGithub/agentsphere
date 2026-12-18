"use client";

import { useState } from "react";
import { api, useData, useMe, when } from "@/components/api";
import { Badge, ErrorBox, Field, Json, Loading, Notice, PageHeader, Section } from "@/components/ui";
import { can } from "@/lib/permissions";

type Version = { id: number; version: number; input_schema: unknown; changelog: string; status: string; created_by: string; reviewed_by: string | null; created_at: string };
type Tool = { id: number; key: string; name: string; description: string; handler: string; side_effect: boolean; requires_approval: boolean; enabled: boolean; current_version: number; secret_id: number | null; secret_name: string | null; secret_masked: string | null; input_schema: unknown; agents: string[] | null; versions: Version[] };
type Secret = { id: number; name: string; masked: string; created_by: string; created_at: string; used_by: string[] | null };

export default function Tools() {
  const me = useMe();
  const tools = useData<Tool[]>("/api/tools");
  const secrets = useData<Secret[]>("/api/secrets");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [draft, setDraft] = useState({ schema: "", changelog: "" });
  const [secret, setSecret] = useState({ name: "", value: "" });

  async function act(fn: () => Promise<unknown>, ok: string) {
    setErr(null);
    setMsg(null);
    try { await fn(); setMsg(ok); tools.reload(); secrets.reload(); } catch (e) { setErr((e as Error).message); }
  }
  if (!me) return null;
  const editTools = can(me, "tools.edit");
  const owner = can(me, "prompts.review");

  return (
    <div className="space-y-6">
      <PageHeader title="Tool registry" sub="Tools have versioned input schemas; arguments proposed by a model are validated against the published version. Credentials are encrypted and never shown." />
      {msg && <Notice>{msg}</Notice>}
      <ErrorBox error={tools.error || err} />
      {tools.loading ? <Loading /> : (
        <div className="space-y-3">
          {(tools.data ?? []).map((t) => {
            const pending = t.versions.find((v) => v.status === "draft");
            return (
              <Section key={t.id} title={<span className="flex flex-wrap items-center gap-2">{t.name}<span className="mono font-normal text-muted">{t.key}@v{t.current_version}</span>
                {t.requires_approval && <Badge tone="warn">needs approval</Badge>}{t.side_effect && !t.requires_approval && <Badge tone="neutral">side effect</Badge>}{!t.enabled && <Badge tone="bad">disabled</Badge>}{pending && <Badge tone="accent">{`v${pending.version} in review`}</Badge>}</span>}
                actions={<button className="btn btn-sm" onClick={() => { setOpen(open === t.id ? null : t.id); setDraft({ schema: JSON.stringify(t.input_schema, null, 2), changelog: "" }); }}>{open === t.id ? "Close" : "Details"}</button>}>
                <div className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2.5 text-sm">
                  <span className="text-muted">{t.description}</span>
                  <span className="mono text-muted">agents: {t.agents?.join(", ") ?? "none"}</span>
                  <span className="mono text-muted">credential: {t.secret_name ? `${t.secret_name} ${t.secret_masked}` : "none"}</span>
                </div>
                {open === t.id && (
                  <div className="grid gap-4 border-t border-line p-4 lg:grid-cols-2">
                    <div className="space-y-3">
                      <div><div className="label">Published schema (v{t.current_version})</div><Json value={t.input_schema} /></div>
                      <div>
                        <div className="label">Versions</div>
                        <ul className="space-y-1 text-sm">
                          {t.versions.map((v) => (
                            <li key={v.id} className="flex flex-wrap items-center gap-2">
                              <span className="mono">v{v.version}</span><Badge>{v.status}</Badge><span className="text-muted">{v.changelog} · {v.created_by}{v.reviewed_by && ` → ${v.reviewed_by}`} · {when(v.created_at)}</span>
                              {v.status === "draft" && owner && v.created_by !== me.id && <>
                                <button className="btn btn-sm" onClick={() => act(() => api(`/api/tool-versions/${v.id}/review`, { method: "POST", json: { decision: "approve" } }), `${t.key} v${v.version} published`)}>Publish</button>
                                <button className="btn-danger btn-sm" onClick={() => act(() => api(`/api/tool-versions/${v.id}/review`, { method: "POST", json: { decision: "reject" } }), "Rejected")}>Reject</button>
                              </>}
                            </li>
                          ))}
                        </ul>
                      </div>
                      {editTools && (
                        <div className="flex flex-wrap items-center gap-3 text-sm">
                          <label className="flex items-center gap-1.5"><input type="checkbox" className="accent-accent" checked={t.enabled} onChange={(e) => act(() => api(`/api/tools/${t.id}`, { method: "PATCH", json: { enabled: e.target.checked } }), "Saved")} />Enabled</label>
                          {t.side_effect && <label className="flex items-center gap-1.5" title={owner ? "" : "Only an owner can change this"}><input type="checkbox" className="accent-accent" disabled={!owner} checked={t.requires_approval} onChange={(e) => act(() => api(`/api/tools/${t.id}`, { method: "PATCH", json: { requires_approval: e.target.checked } }), "Saved")} />Requires human approval</label>}
                          <label className="flex items-center gap-1.5">Credential
                            <select className="input w-44 py-1" value={t.secret_id ?? ""} onChange={(e) => act(() => api(`/api/tools/${t.id}`, { method: "PATCH", json: { secret_id: e.target.value ? Number(e.target.value) : null } }), "Saved")}>
                              <option value="">none</option>{(secrets.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </select>
                          </label>
                        </div>
                      )}
                    </div>
                    {editTools && !pending && (
                      <div className="space-y-2">
                        <div className="label">Propose schema v{t.current_version + 1}</div>
                        <textarea className="input mono min-h-48" value={draft.schema} onChange={(e) => setDraft({ ...draft, schema: e.target.value })} aria-label="New input schema" />
                        <input className="input" placeholder="Changelog" value={draft.changelog} onChange={(e) => setDraft({ ...draft, changelog: e.target.value })} aria-label="Changelog" />
                        <button className="btn" disabled={draft.changelog.length < 3} onClick={() => act(async () => { let schema; try { schema = JSON.parse(draft.schema); } catch { throw new Error("Schema is not valid JSON"); } await api(`/api/tools/${t.id}/versions`, { method: "POST", json: { input_schema: schema, changelog: draft.changelog } }); }, "Schema change sent for owner review")}>Submit for review</button>
                      </div>
                    )}
                  </div>
                )}
              </Section>
            );
          })}
        </div>
      )}

      <Section title="Secrets">
        <ul className="divide-y divide-line">
          {(secrets.data ?? []).map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
              <span><span className="mono font-medium">{s.name}</span> <span className="mono text-muted">{s.masked}</span></span>
              <span className="text-xs text-muted">used by {s.used_by?.join(", ") ?? "nothing"} · set by {s.created_by} {when(s.created_at)}</span>
            </li>
          ))}
        </ul>
        {can(me, "secrets.manage") && (
          <form className="grid gap-2 border-t border-line p-4 md:grid-cols-[200px_1fr_auto]" onSubmit={(e) => { e.preventDefault(); act(async () => { await api("/api/secrets", { method: "PUT", json: secret }); setSecret({ name: "", value: "" }); }, "Secret saved (encrypted)"); }}>
            <Field label="Name"><input className="input mono" placeholder="CRM_TOKEN" value={secret.name} onChange={(e) => setSecret({ ...secret, name: e.target.value.toUpperCase() })} /></Field>
            <Field label="Value (write-only)"><input className="input mono" type="password" autoComplete="off" value={secret.value} onChange={(e) => setSecret({ ...secret, value: e.target.value })} /></Field>
            <div className="flex items-end"><button className="btn w-full" disabled={!secret.name || secret.value.length < 8}>Save / rotate</button></div>
          </form>
        )}
      </Section>
    </div>
  );
}
