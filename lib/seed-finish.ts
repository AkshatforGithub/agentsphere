// Runs after db/seed.sql: encrypts the demo tool credentials and indexes the seeded documents.
// Plain module (relative imports only) so scripts/db-setup.mjs can import it directly with Node.
import type { ClientBase } from "pg";
import { seal } from "./security/crypto.ts";
import { indexDocument } from "./knowledge/indexer.ts";

const DEMO_SECRETS = [
  { tenant: "acme", name: "WEATHER_API_KEY", value: "wx_live_acme7Hq2Lm9Rt4", by: "olivia", tool: "weather_lookup" },
  { tenant: "acme", name: "SMTP_PASSWORD", value: "smtp-acme-Zr81-pQ02", by: "olivia", tool: "send_email" },
  { tenant: "globex", name: "SMTP_PASSWORD", value: "smtp-globex-Kx55-vW71", by: "grace", tool: "send_email" },
];

export async function finishSeed(client: ClientBase) {
  for (const s of DEMO_SECRETS) {
    const sealed = seal(s.value, `${s.tenant}:${s.name}`);
    const { rows: [row] } = await client.query(
      "INSERT INTO secrets (tenant_id, name, ciphertext, iv, tag, last4, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [s.tenant, s.name, sealed.ciphertext, sealed.iv, sealed.tag, s.value.slice(-4), s.by],
    );
    await client.query("UPDATE tools SET secret_id = $1 WHERE tenant_id = $2 AND key = $3", [row.id, s.tenant, s.tool]);
  }
  const { rows } = await client.query("SELECT id, tenant_id FROM documents WHERE status = 'pending' ORDER BY id");
  for (const d of rows) await indexDocument(client, d.tenant_id, Number(d.id));
}
