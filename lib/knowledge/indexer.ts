// Plain module (relative imports only) so the seed script can import it directly with Node.
import type { ClientBase } from "pg";
import { chunkText, extractText, hashingEmbedder, PipelineError, toVector, type Embedder, type Format } from "./pipeline.ts";

export type IndexResult = { status: "indexed" | "failed"; chunks: number; flagged: boolean; error?: string };

/**
 * (Re)builds a document's chunks inside the caller's transaction. The document row is locked, old
 * chunks are replaced, so running it twice gives the same result (safe to retry).
 */
export async function indexDocument(client: ClientBase, tenantId: string, docId: number, embedder: Embedder = hashingEmbedder): Promise<IndexResult> {
  const { rows: [doc] } = await client.query(
    "SELECT id, source_id, format, content FROM documents WHERE id = $1 AND tenant_id = $2 FOR UPDATE",
    [docId, tenantId],
  );
  if (!doc) throw new PipelineError("NOT_FOUND", "Document not found");
  await client.query("UPDATE documents SET status = 'processing' WHERE id = $1", [docId]);
  try {
    const text = extractText(doc.format as Format, doc.content);
    const chunks = chunkText(text);
    if (!chunks.length) throw new PipelineError("NO_TEXT", "No text could be extracted");
    const vectors = await embedder.embed(chunks.map((c) => c.content));
    await client.query("DELETE FROM chunks WHERE document_id = $1", [docId]);
    for (const c of chunks) {
      await client.query(
        "INSERT INTO chunks (tenant_id, document_id, source_id, ord, content, tokens, flagged, metadata, embedding) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [tenantId, docId, doc.source_id, c.ord, c.content, c.tokens, c.flagged, JSON.stringify({ ...c.metadata, embedder: embedder.name }), toVector(vectors[c.ord])],
      );
    }
    const flagged = chunks.some((c) => c.flagged);
    await client.query(
      "UPDATE documents SET status = 'indexed', error = NULL, chunk_count = $2, flagged = $3, index_version = index_version + 1, indexed_at = now() WHERE id = $1",
      [docId, chunks.length, flagged],
    );
    return { status: "indexed", chunks: chunks.length, flagged };
  } catch (e) {
    if (!(e instanceof PipelineError)) throw e;
    await client.query("DELETE FROM chunks WHERE document_id = $1", [docId]);
    await client.query("UPDATE documents SET status = 'failed', error = $2, chunk_count = 0 WHERE id = $1", [docId, e.message]);
    return { status: "failed", chunks: 0, flagged: false, error: e.message };
  }
}
