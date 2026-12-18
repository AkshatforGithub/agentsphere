"use client";

import { Fragment, useState } from "react";
import { api, getUser, num, useData, useMe, when } from "@/components/api";
import { Badge, ErrorBox, Loading, Notice, PageHeader, Section } from "@/components/ui";
import { can } from "@/lib/permissions";

type Doc = { id: number; filename: string; format: string; size_bytes: number; status: string; error: string | null; chunk_count: number; flagged: boolean; index_version: number; created_by: string; created_at: string };
type Source = { id: number; name: string; description: string; documents: number; chunks: number; agents: string[] | null; docs: Doc[] };
type Chunk = { ord: number; content: string; tokens: number; flagged: boolean; metadata: { matches?: string[] } };
type Passage = { document: string; content: string; score: number; flagged: boolean };

export default function Knowledge() {
  const me = useMe();
  const { data, error, loading, reload } = useData<Source[]>("/api/knowledge");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [chunks, setChunks] = useState<Record<number, Chunk[]>>({});
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Passage[] | null>(null);
  const [newSource, setNewSource] = useState("");
  const edit = me ? can(me, "knowledge.edit") : false;

  async function act(fn: () => Promise<string>) {
    setErr(null);
    setMsg(null);
    try { setMsg(await fn()); reload(); } catch (e) { setErr((e as Error).message); }
  }

  async function upload(sourceId: number, file: File) {
    await act(async () => {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/knowledge/${sourceId}/documents`, { method: "POST", headers: { "x-demo-user": getUser()?.id ?? "" }, body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message ?? "Upload failed");
      if (j.duplicate) return `${file.name} has the same content as ${j.filename}; kept the existing document`;
      return j.status === "indexed" ? `${file.name}: indexed into ${j.chunks} chunks${j.flagged ? " (some passages flagged as possible prompt injection)" : ""}` : `${file.name} failed: ${j.error}`;
    });
  }

  async function toggleChunks(id: number) {
    if (chunks[id]) { const c = { ...chunks }; delete c[id]; setChunks(c); return; }
    try { setChunks({ ...chunks, [id]: await api<Chunk[]>(`/api/documents/${id}`) }); } catch (e) { setErr((e as Error).message); }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Knowledge" sub="Upload .txt, .md, .csv or .json (≤200 KB). Files are validated, chunked with overlap, embedded and searched only inside this workspace." />
      {msg && <Notice>{msg}</Notice>}
      <ErrorBox error={error || err} />

      <Section title="Try retrieval">
        <form className="flex gap-2 p-4" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { setHits((await api<{ passages: Passage[] }>("/api/knowledge/search", { method: "POST", json: { query: q } })).passages); } catch (er) { setErr((er as Error).message); } }}>
          <input className="input" placeholder="e.g. how long do refunds take?" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search query" />
          <button className="btn" disabled={q.trim().length < 2}>Search</button>
        </form>
        {hits && (
          <ul className="divide-y divide-line border-t border-line">
            {hits.map((h, i) => (
              <li key={i} className="px-4 py-2 text-sm">
                <div className="mono flex justify-between text-muted"><span>{h.document}</span><span>score {h.score}</span></div>
                <p className={h.flagged ? "text-bad" : ""}>{h.content}</p>
              </li>
            ))}
            {!hits.length && <li className="px-4 py-2 text-sm text-muted">No matching passages.</li>}
          </ul>
        )}
      </Section>

      {loading ? <Loading /> : (data ?? []).map((s) => (
        <Section key={s.id} title={<>{s.name} <span className="text-xs font-normal text-muted">· {s.documents} docs · {num(s.chunks)} chunks{s.agents ? ` · used by ${s.agents.join(", ")}` : ""}</span></>}
          actions={edit && (
            <label className="btn btn-sm cursor-pointer">Upload<input type="file" accept=".txt,.md,.csv,.json" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(s.id, f); e.target.value = ""; }} /></label>
          )}>
          {s.description && <p className="border-b border-line px-4 py-2 text-xs text-muted">{s.description}</p>}
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>File</th><th>Status</th><th className="text-right">Chunks</th><th className="hidden md:table-cell">Added</th><th /></tr></thead>
              <tbody>
                {s.docs.map((d) => (
                  <Fragment key={d.id}>
                    <tr>
                      <td><span className="mono">{d.filename}</span><div className="text-xs text-muted">{d.format} · {(d.size_bytes / 1000).toFixed(1)} KB · index v{d.index_version}</div></td>
                      <td><Badge>{d.status}</Badge>{d.flagged && <span className="ml-1"><Badge tone="bad">injection flagged</Badge></span>}{d.error && <div className="text-xs text-bad">{d.error}</div>}</td>
                      <td className="mono text-right">{d.chunk_count}</td>
                      <td className="hidden text-muted md:table-cell">{when(d.created_at)} · {d.created_by}</td>
                      <td className="text-right whitespace-nowrap">
                        <button className="btn btn-sm" onClick={() => toggleChunks(d.id)}>{chunks[d.id] ? "Hide" : "Chunks"}</button>
                        {edit && <>
                          <button className="btn btn-sm ml-1" onClick={() => act(async () => { const r = await api<{ chunks: number }>(`/api/documents/${d.id}/reindex`, { method: "POST" }); return `${d.filename} re-indexed (${r.chunks} chunks)`; })}>Re-index</button>
                          <button className="btn-danger btn-sm ml-1" onClick={() => act(async () => { await api(`/api/documents/${d.id}`, { method: "DELETE" }); return `${d.filename} deleted`; })}>Delete</button>
                        </>}
                      </td>
                    </tr>
                    {chunks[d.id] && (
                      <tr><td colSpan={5} className="bg-panel">
                        <ol className="space-y-2">
                          {chunks[d.id].map((c) => (
                            <li key={c.ord} className="text-sm">
                              <span className="mono text-muted">#{c.ord} · {c.tokens} tok</span>{c.flagged && <span className="ml-2"><Badge tone="bad">withheld from agents</Badge></span>}
                              <p className="whitespace-pre-wrap">{c.content}</p>
                            </li>
                          ))}
                        </ol>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
                {!s.docs.length && <tr><td colSpan={5} className="text-muted">No documents yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </Section>
      ))}

      {edit && (
        <form className="flex max-w-md gap-2" onSubmit={(e) => { e.preventDefault(); act(async () => { await api("/api/knowledge", { method: "POST", json: { name: newSource } }); setNewSource(""); return "Source created"; }); }}>
          <input className="input" placeholder="New source name" value={newSource} onChange={(e) => setNewSource(e.target.value)} aria-label="New source name" />
          <button className="btn" disabled={newSource.trim().length < 2}>Add source</button>
        </form>
      )}
    </div>
  );
}
