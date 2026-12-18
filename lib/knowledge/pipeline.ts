// Document pipeline: validate -> extract -> chunk -> embed.
// Plain module (relative imports only) so the seed script can import it directly with Node.
import { createHash } from "node:crypto";
import { scanInjection } from "../security/injection.ts";

export const FORMATS = ["txt", "md", "csv", "json"] as const;
export type Format = (typeof FORMATS)[number];
export const MAX_BYTES = 200_000;
export const EMBED_DIM = 256;

export class PipelineError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function detectFormat(filename: string): Format {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (!(FORMATS as readonly string[]).includes(ext)) throw new PipelineError("UNSUPPORTED_FORMAT", `Only ${FORMATS.join(", ")} files are supported`);
  return ext as Format;
}

/** File checks before anything is stored. */
export function validateFile(filename: string, content: string): { format: Format; size: number; hash: string } {
  if (!/^[\w .()-]{1,120}$/.test(filename)) throw new PipelineError("BAD_FILENAME", "File name has unsupported characters");
  const format = detectFormat(filename);
  const size = Buffer.byteLength(content, "utf8");
  if (size === 0 || !content.trim()) throw new PipelineError("EMPTY_FILE", "File is empty");
  if (size > MAX_BYTES) throw new PipelineError("FILE_TOO_LARGE", `File is larger than ${MAX_BYTES / 1000} KB`);
  if (content.includes("\u0000") || content.includes("\uFFFD")) throw new PipelineError("NOT_TEXT", "File is not valid UTF-8 text");
  return { format, size, hash: createHash("sha256").update(content).digest("hex") };
}

/** Turns each format into plain text that reads well when retrieved. */
export function extractText(format: Format, content: string): string {
  switch (format) {
    case "txt":
      return content.replace(/\r\n/g, "\n").trim();
    case "md":
      return content
        .replace(/\r\n/g, "\n")
        .replace(/```[\s\S]*?```/g, (m) => m.replace(/```\w*/g, ""))
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/^#{1,6}\s*/gm, "")
        .replace(/(\*\*|__|`)/g, "")
        .trim();
    case "csv": {
      const rows = parseCsv(content);
      if (rows.length < 2) throw new PipelineError("BAD_CSV", "CSV needs a header row and at least one data row");
      const [head, ...data] = rows;
      return data.map((r) => head.map((h, i) => `${h}: ${r[i] ?? ""}`).join("; ")).join("\n");
    }
    case "json": {
      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        throw new PipelineError("BAD_JSON", "JSON could not be parsed");
      }
      const lines: string[] = [];
      flatten(parsed, "", lines);
      return lines.join("\n");
    }
  }
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell.trim()); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim()); cell = "";
      if (row.some((c) => c)) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some((c) => c)) rows.push(row);
  return rows;
}

function flatten(v: unknown, path: string, out: string[]) {
  if (v === null || typeof v !== "object") {
    out.push(`${path || "value"}: ${String(v)}`);
  } else if (Array.isArray(v)) {
    v.forEach((x, i) => flatten(x, `${path}[${i}]`, out));
  } else {
    for (const [k, x] of Object.entries(v)) flatten(x, path ? `${path}.${k}` : k, out);
  }
}

export type Chunk = { ord: number; content: string; tokens: number; flagged: boolean; metadata: { start: number; end: number; matches?: string[] } };

export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

/**
 * Packs paragraphs into chunks of about `size` characters. Consecutive chunks overlap by up to `overlap`
 * characters so a fact split across a boundary is still retrievable. Deterministic, so re-indexing the
 * same text yields the same chunks.
 */
export function chunkText(text: string, size = 420, overlap = 80): Chunk[] {
  const paras = text.split(/\n{2,}|\n(?=\S+:)/).map((p) => p.trim()).filter(Boolean);
  const pieces: string[] = [];
  for (const p of paras) {
    if (p.length <= size) pieces.push(p);
    else for (let i = 0; i < p.length; i += size - overlap) pieces.push(p.slice(i, i + size));
  }
  const chunks: string[] = [];
  let cur = "";
  for (const p of pieces) {
    if (cur && cur.length + p.length + 1 > size) {
      chunks.push(cur);
      const tail = cur.slice(-overlap);
      cur = tail.includes(" ") ? tail.slice(tail.indexOf(" ") + 1) : "";
      cur = cur ? `${cur}\n${p}` : p;
    } else cur = cur ? `${cur}\n${p}` : p;
  }
  if (cur) chunks.push(cur);
  let pos = 0;
  return chunks.map((c, ord) => {
    const start = Math.max(0, text.indexOf(c.slice(0, 40), Math.max(0, pos - overlap)));
    pos = start + c.length;
    const scan = scanInjection(c);
    return { ord, content: c, tokens: estimateTokens(c), flagged: scan.flagged, metadata: { start, end: start + c.length, ...(scan.flagged ? { matches: scan.matches } : {}) } };
  });
}

/** Swappable embedding interface; the default is a local hashing embedder so no key is needed. */
export interface Embedder {
  name: string;
  dim: number;
  embed(texts: string[]): Promise<number[][]>;
}

const STOP = new Set("a an and are as at be by for from has have how i in is it its of on or our that the this to was we what when where which who will with you your can do does".split(" "));

export function tokenize(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !STOP.has(w) && w.length > 1)
    .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w));
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Feature hashing over words and word bigrams, L2-normalized (cosine-ready). */
export function hashEmbed(text: string, dim = EMBED_DIM): number[] {
  const v = new Array<number>(dim).fill(0);
  const words = tokenize(text);
  const feats = [...words, ...words.slice(1).map((w, i) => `${words[i]}_${w}`)];
  for (const f of feats) {
    const h = fnv1a(f);
    v[h % dim] += (h & 0x80000000) ? -1 : 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return norm ? v.map((x) => +(x / norm).toFixed(6)) : v;
}

export const hashingEmbedder: Embedder = {
  name: "hash-256",
  dim: EMBED_DIM,
  embed: async (texts) => texts.map((t) => hashEmbed(t)),
};

export const toVector = (v: number[]) => `[${v.join(",")}]`;
