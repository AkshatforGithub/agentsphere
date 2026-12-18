import { z } from "zod";
import { query, tx, pool } from "../db";
import { readTenant, writeTenant } from "../access";
import { audit, securityEvent } from "../audit";
import { AppError, badRequest, conflict, notFound } from "../errors";
import { pgCode, UNIQUE } from "../pg-errors";
import { parse } from "../validate";
import { PipelineError, validateFile } from "../knowledge/pipeline";
import { indexDocument } from "../knowledge/indexer";
import { searchChunks } from "../knowledge/search";
import type { User } from "../user";

export async function listSources(u: User, url: URL) {
  const tenant = readTenant(u, url);
  const sources = await query<{ id: number; [k: string]: unknown }>(
    `SELECT k.id, k.name, k.description, k.created_at,
       (SELECT count(*)::int FROM documents d WHERE d.source_id = k.id) AS documents,
       (SELECT coalesce(sum(chunk_count), 0)::int FROM documents d WHERE d.source_id = k.id) AS chunks,
       (SELECT array_agg(a.name ORDER BY a.name) FROM agent_sources x JOIN agents a ON a.id = x.agent_id WHERE x.source_id = k.id) AS agents
     FROM knowledge_sources k WHERE k.tenant_id = $1 ORDER BY k.id`,
    [tenant],
  );
  const docs = await query<{ source_id: number }>(
    "SELECT id, source_id, filename, format, size_bytes, status, error, chunk_count, flagged, index_version, created_by, created_at, indexed_at FROM documents WHERE tenant_id = $1 ORDER BY id DESC",
    [tenant],
  );
  return sources.map((s) => ({ ...s, docs: docs.filter((d) => d.source_id === s.id) }));
}

const Source = z.object({ name: z.string().trim().min(2).max(60), description: z.string().trim().max(300).default("") });

export async function createSource(u: User, input: unknown) {
  const tenant = writeTenant(u, "knowledge.edit");
  const v = parse(Source, input);
  try {
    return await tx(async (c) => {
      const { rows: [s] } = await c.query("INSERT INTO knowledge_sources (tenant_id, name, description) VALUES ($1, $2, $3) RETURNING id", [tenant, v.name, v.description]);
      await audit(c, tenant, u.id, "source.create", "knowledge_source", s.id, null, v);
      return { id: s.id, ...v };
    });
  } catch (e) {
    if (pgCode(e) === UNIQUE) throw conflict("DUPLICATE", "A source with this name already exists");
    throw e;
  }
}

async function ownSource(tenant: string, sourceId: number, actor: string) {
  const [s] = await query("SELECT id, tenant_id FROM knowledge_sources WHERE id = $1", [sourceId]);
  if (!s) throw notFound("Knowledge source not found");
  if (s.tenant_id !== tenant) {
    await securityEvent(pool, tenant, "cross_tenant", { actor, source_id: sourceId, owner: "other tenant" });
    throw notFound("Knowledge source not found");
  }
}

/**
 * Validates, stores and indexes a file in one transaction. Uploading the same content to the same source
 * again returns the existing document instead of a duplicate.
 */
export async function uploadDocument(u: User, sourceId: number, filename: string, content: string) {
  const tenant = writeTenant(u, "knowledge.edit");
  let meta;
  try {
    meta = validateFile(filename, content);
  } catch (e) {
    if (e instanceof PipelineError) throw new AppError(400, e.code, e.message);
    throw e;
  }
  await ownSource(tenant, sourceId, u.id);
  return tx(async (c) => {
    const { rows: [doc] } = await c.query(
      `INSERT INTO documents (tenant_id, source_id, filename, format, size_bytes, content_hash, content, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (source_id, content_hash) DO NOTHING RETURNING id`,
      [tenant, sourceId, filename, meta.format, meta.size, meta.hash, content, u.id],
    );
    if (!doc) {
      const { rows: [prev] } = await c.query("SELECT id, filename, status, chunk_count FROM documents WHERE source_id = $1 AND content_hash = $2", [sourceId, meta.hash]);
      return { id: prev.id, duplicate: true, status: prev.status, chunks: prev.chunk_count, filename: prev.filename };
    }
    const r = await indexDocument(c, tenant, doc.id);
    if (r.flagged) await securityEvent(c, tenant, "prompt_injection", { where: "ingestion", document_id: doc.id, filename });
    await audit(c, tenant, u.id, "document.upload", "document", doc.id, null, { filename, status: r.status, chunks: r.chunks, flagged: r.flagged });
    return { id: doc.id, duplicate: false, filename, ...r };
  });
}

/** Rebuilds chunks from the stored text; repeatable and safe to retry. */
export async function reindexDocument(u: User, docId: number) {
  const tenant = writeTenant(u, "knowledge.edit");
  return tx(async (c) => {
    const { rows: [d] } = await c.query("SELECT id FROM documents WHERE id = $1 AND tenant_id = $2", [docId, tenant]);
    if (!d) throw notFound("Document not found");
    const r = await indexDocument(c, tenant, docId);
    await audit(c, tenant, u.id, "document.reindex", "document", docId, null, r);
    return { id: docId, ...r };
  });
}

export async function deleteDocument(u: User, docId: number) {
  const tenant = writeTenant(u, "knowledge.edit");
  return tx(async (c) => {
    const { rows: [d] } = await c.query("DELETE FROM documents WHERE id = $1 AND tenant_id = $2 RETURNING filename", [docId, tenant]);
    if (!d) throw notFound("Document not found");
    await audit(c, tenant, u.id, "document.delete", "document", docId, { filename: d.filename }, null);
    return { id: docId, deleted: true };
  });
}

export async function documentChunks(u: User, url: URL, docId: number) {
  const tenant = readTenant(u, url);
  const rows = await query("SELECT ord, content, tokens, flagged, metadata FROM chunks WHERE document_id = $1 AND tenant_id = $2 ORDER BY ord", [docId, tenant]);
  if (!rows.length) {
    const [d] = await query("SELECT id FROM documents WHERE id = $1 AND tenant_id = $2", [docId, tenant]);
    if (!d) throw notFound("Document not found");
  }
  return rows;
}

const Search = z.object({ query: z.string().trim().min(2).max(300), source_ids: z.array(z.number().int().positive()).max(20).optional(), k: z.number().int().min(1).max(10).default(4) });

/**
 * Search for a tenant. Asking for another tenant's source is treated as a cross-tenant attempt:
 * logged and answered with 404, never with data.
 */
export async function search(tenant: string, actor: string, input: unknown) {
  const v = parse(Search, input);
  const own = (await query<{ id: number }>("SELECT id FROM knowledge_sources WHERE tenant_id = $1", [tenant])).map((r) => r.id);
  const ids = v.source_ids ?? own;
  const foreign = ids.filter((id) => !own.includes(id));
  if (foreign.length) {
    await securityEvent(pool, tenant, "cross_tenant", { actor, source_ids: foreign });
    throw notFound("Knowledge source not found");
  }
  if (!ids.length) throw badRequest("No knowledge sources to search");
  return { query: v.query, passages: await searchChunks(pool, tenant, ids, v.query, v.k) };
}

export async function searchAsUser(u: User, url: URL, input: unknown) {
  return search(readTenant(u, url), u.id, input);
}
