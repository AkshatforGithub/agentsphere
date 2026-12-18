import { hashEmbed, toVector } from "./pipeline";

type Q = { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

export type Passage = { chunk_id: number; document: string; source_id: number; content: string; score: number; flagged: boolean };

/**
 * Vector search that is always scoped to one tenant and an explicit list of sources. The tenant comes
 * from the caller's identity, never from model output. Chunks flagged as possible prompt injection are
 * returned with their text withheld.
 */
export async function searchChunks(db: Q, tenantId: string, sourceIds: number[], text: string, k = 4): Promise<Passage[]> {
  const vec = hashEmbed(text);
  if (!sourceIds.length || vec.every((x) => x === 0)) return [];
  const { rows } = await db.query(
    `SELECT c.id, d.filename, c.source_id, c.content, c.flagged, 1 - (c.embedding <=> $3) AS score
     FROM chunks c JOIN documents d ON d.id = c.document_id AND d.tenant_id = c.tenant_id
     WHERE c.tenant_id = $1 AND c.source_id = ANY($2) AND d.status = 'indexed'
     ORDER BY c.embedding <=> $3 LIMIT $4`,
    [tenantId, sourceIds, toVector(vec), Math.min(10, Math.max(1, k))],
  );
  return rows
    .filter((r) => Number(r.score) > 0.05)
    .map((r) => ({
      chunk_id: Number(r.id),
      document: String(r.filename),
      source_id: Number(r.source_id),
      content: r.flagged ? "[withheld: this passage looks like a prompt-injection attempt]" : String(r.content),
      score: Math.round(Number(r.score) * 1000) / 1000,
      flagged: Boolean(r.flagged),
    }));
}
