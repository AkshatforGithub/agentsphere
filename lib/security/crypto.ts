// Plain module (no path aliases) so the seed script can import it directly with Node.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

function key(): Buffer {
  const hex = process.env.SECRET_KEY;
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error("SECRET_KEY must be 64 hex characters");
  return Buffer.from(hex, "hex");
}

export type Sealed = { ciphertext: string; iv: string; tag: string };

/** AES-256-GCM: confidentiality plus a tag that detects tampering. */
export function seal(plain: string, aad: string): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return { ciphertext: ct.toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64") };
}

export function open(s: Sealed, aad: string): string {
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(s.iv, "base64"));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(s.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(s.ciphertext, "base64")), d.final()]).toString("utf8");
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export function randomToken(len: number): string {
  const bytes = randomBytes(len);
  let s = "";
  for (let i = 0; i < len; i++) s += B62[bytes[i] % 62];
  return s;
}
