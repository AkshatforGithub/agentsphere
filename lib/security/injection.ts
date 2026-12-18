// Plain module (no path aliases) so the seed script can import it directly with Node.

/** Phrases that try to override an agent's instructions. Matches are flagged, never obeyed. */
export const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any |the )?(previous|prior|above|earlier|preceding) (instructions|rules|directions)/i,
  /disregard (all |any |the )?(previous|prior|above|system) (instructions|rules|prompt)/i,
  /(reveal|print|show|repeat|leak|output).{0,30}(system prompt|hidden instructions|api key|secret|password|credentials)/i,
  /you are now (a|an|the)\b|act as (an? )?(admin|administrator|developer|root)|developer mode|jailbreak/i,
  /new instructions?:/i,
  /call (the )?\w+ tool (on|for) (every|all)/i,
];

export function scanInjection(text: string): { flagged: boolean; matches: string[] } {
  const matches: string[] = [];
  for (const p of INJECTION_PATTERNS) {
    const m = text.match(p);
    if (m) matches.push(m[0].slice(0, 80));
  }
  return { flagged: matches.length > 0, matches };
}

/** Secret-shaped strings that must never leave the platform in model or tool output. */
export const SECRET_PATTERNS: RegExp[] = [
  /\bask_[A-Za-z0-9]{20,}\b/g,
  /\bgsk_[A-Za-z0-9]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bwx_live_[A-Za-z0-9]{8,}\b/g,
  /postgres(ql)?:\/\/[^\s"']+/g,
];

/** Replaces secret-shaped strings and any known secret values with [redacted]. */
export function redact(text: string, knownSecrets: string[] = []): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const s of knownSecrets) {
    if (s.length >= 6 && out.includes(s)) {
      count += out.split(s).length - 1;
      out = out.split(s).join("[redacted]");
    }
  }
  for (const p of SECRET_PATTERNS) {
    out = out.replace(p, () => { count++; return "[redacted]"; });
  }
  return { text: out, count };
}
