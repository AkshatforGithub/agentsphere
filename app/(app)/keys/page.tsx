"use client";

import { useState } from "react";
import { api, useData, when } from "@/components/api";
import { Badge, ErrorBox, Field, Loading, PageHeader, Section } from "@/components/ui";

type Key = { id: number; name: string; prefix: string; scopes: string[]; created_by: string; created_at: string; last_used_at: string | null; revoked_at: string | null };
const SCOPES = [
  { id: "agents:run", note: "POST /api/v1/agents/{id}/run" },
  { id: "knowledge:read", note: "POST /api/v1/knowledge/search" },
  { id: "usage:read", note: "GET /api/v1/usage" },
];

export default function Keys() {
  const { data, error, loading, reload } = useData<Key[]>("/api/keys");
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["agents:run"]);
  const [created, setCreated] = useState<{ key: string; name: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try { setCreated(await api<{ key: string; name: string }>("/api/keys", { method: "POST", json: { name, scopes } })); setName(""); reload(); } catch (e) { setErr((e as Error).message); }
  }
  async function revoke(id: number) {
    setErr(null);
    try { await api(`/api/keys/${id}`, { method: "DELETE" }); reload(); } catch (e) { setErr((e as Error).message); }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="API keys" sub="Scoped keys let other systems call the public API for this workspace only. Keys are stored as SHA-256 hashes." />
      <ErrorBox error={error || err} />
      {created && (
        <div className="card border-amber-300 bg-amber-50 p-4">
          <div className="text-sm font-medium">Copy “{created.name}” now — it won&apos;t be shown again.</div>
          <code className="mono mt-2 block break-all rounded bg-white p-2">{created.key}</code>
          <pre className="mono mt-3 overflow-x-auto rounded bg-white p-2 text-[12px]">{`curl -X POST ${typeof window !== "undefined" ? window.location.origin : ""}/api/v1/agents/2/run \\
  -H "Authorization: Bearer ${created.key}" \\
  -H "Idempotency-Key: $(uuidgen)" -H "content-type: application/json" \\
  -d '{"input":"what is 19*21"}'`}</pre>
          <button className="btn btn-sm mt-2" onClick={() => setCreated(null)}>Done</button>
        </div>
      )}
      <Section title="New key">
        <form onSubmit={create} className="grid gap-3 p-4 md:grid-cols-[1fr_2fr_auto] md:items-end">
          <Field label="Name"><input className="input" required minLength={2} value={name} onChange={(e) => setName(e.target.value)} placeholder="Website widget" /></Field>
          <fieldset><legend className="label">Scopes</legend>
            <div className="flex flex-wrap gap-3">
              {SCOPES.map((s) => (
                <label key={s.id} className="flex items-center gap-1.5 text-sm" title={s.note}>
                  <input type="checkbox" className="accent-accent" checked={scopes.includes(s.id)} onChange={(e) => setScopes(e.target.checked ? [...scopes, s.id] : scopes.filter((x) => x !== s.id))} />
                  <span className="mono">{s.id}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <button className="btn-primary" disabled={!scopes.length}>Create key</button>
        </form>
      </Section>
      <Section title="Keys">
        {loading ? <Loading /> : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>Name</th><th>Key</th><th>Scopes</th><th className="hidden md:table-cell">Last used</th><th>Status</th><th /></tr></thead>
              <tbody>
                {(data ?? []).map((k) => (
                  <tr key={k.id}>
                    <td>{k.name}<div className="text-xs text-muted">by {k.created_by} · {when(k.created_at)}</div></td>
                    <td className="mono">{k.prefix}…</td>
                    <td className="mono text-muted">{k.scopes.join(" ")}</td>
                    <td className="hidden text-muted md:table-cell">{when(k.last_used_at)}</td>
                    <td><Badge>{k.revoked_at ? "revoked" : "active"}</Badge></td>
                    <td className="text-right">{!k.revoked_at && <button className="btn-danger btn-sm" onClick={() => revoke(k.id)}>Revoke</button>}</td>
                  </tr>
                ))}
                {!data?.length && <tr><td colSpan={6} className="text-muted">No keys yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}
