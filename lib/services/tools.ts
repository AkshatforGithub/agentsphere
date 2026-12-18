import { z } from "zod";
import { query, tx } from "../db";
import { readTenant, writeTenant, can } from "../access";
import { audit } from "../audit";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { parse } from "../validate";
import { seal } from "../security/crypto";
import { checkSchemaDef } from "../agents/schema";
import type { User } from "../user";

export async function listTools(u: User, url: URL) {
  const tenant = readTenant(u, url);
  const tools = await query<{ id: number; key: string; current_version: number; secret_masked: string | null; [k: string]: unknown }>(
    `SELECT t.id, t.key, t.name, t.description, t.handler, t.side_effect, t.requires_approval, t.enabled, t.current_version,
       s.name AS secret_name, CASE WHEN s.id IS NULL THEN NULL ELSE '••••' || s.last4 END AS secret_masked, t.secret_id,
       v.input_schema,
       (SELECT array_agg(a.name ORDER BY a.name) FROM agent_tools x JOIN agents a ON a.id = x.agent_id WHERE x.tool_id = t.id) AS agents
     FROM tools t
     JOIN tool_versions v ON v.tool_id = t.id AND v.version = t.current_version
     LEFT JOIN secrets s ON s.id = t.secret_id
     WHERE t.tenant_id = $1 ORDER BY t.id`,
    [tenant],
  );
  const versions = await query(
    "SELECT id, tool_id, version, input_schema, changelog, status, created_by, reviewed_by, created_at FROM tool_versions WHERE tenant_id = $1 ORDER BY tool_id, version DESC",
    [tenant],
  );
  return tools.map((t) => ({ ...t, versions: versions.filter((v) => v.tool_id === t.id) }));
}

const UpdateTool = z.object({
  description: z.string().trim().min(5).max(300).optional(),
  enabled: z.boolean().optional(),
  requires_approval: z.boolean().optional(),
  secret_id: z.number().int().positive().nullable().optional(),
});

export async function updateTool(u: User, id: number, input: unknown) {
  const tenant = writeTenant(u, "tools.edit");
  const v = parse(UpdateTool, input);
  if (!Object.keys(v).length) throw badRequest("Nothing to update");
  return tx(async (c) => {
    const { rows: [t] } = await c.query("SELECT id, description, enabled, requires_approval, side_effect, secret_id FROM tools WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [id, tenant]);
    if (!t) throw notFound("Tool not found");
    if (v.requires_approval !== undefined && v.requires_approval !== t.requires_approval) {
      // turning off human approval changes what agents can do on their own: owner only
      if (!can(u, "prompts.review")) throw forbidden("Only an owner can change whether a tool needs approval");
      if (v.requires_approval && !t.side_effect) throw badRequest("Only tools with side effects can require approval");
    }
    if (v.secret_id) {
      const { rows: [s] } = await c.query("SELECT id FROM secrets WHERE id = $1 AND tenant_id = $2", [v.secret_id, tenant]);
      if (!s) throw notFound("Secret not found");
    }
    const keys = Object.keys(v) as (keyof typeof v)[];
    await c.query(`UPDATE tools SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(", ")} WHERE id = $1 AND tenant_id = $2`, [id, tenant, ...keys.map((k) => v[k])]);
    await audit(c, tenant, u.id, "tool.update", "tool", id, { description: t.description, enabled: t.enabled, requires_approval: t.requires_approval, secret_id: t.secret_id }, v);
    return { id, ...v };
  });
}

const Propose = z.object({ input_schema: z.record(z.string(), z.unknown()), changelog: z.string().trim().min(3).max(300) });

/** A schema change becomes a draft version; it only takes effect after an owner publishes it. */
export async function proposeToolVersion(u: User, toolId: number, input: unknown) {
  const tenant = writeTenant(u, "tools.edit");
  const v = parse(Propose, input);
  const problems = checkSchemaDef(v.input_schema);
  if (problems.length) throw badRequest(`Schema: ${problems[0]}`, problems);
  return tx(async (c) => {
    const { rows: [t] } = await c.query("SELECT id FROM tools WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [toolId, tenant]);
    if (!t) throw notFound("Tool not found");
    const { rows: [open] } = await c.query("SELECT version FROM tool_versions WHERE tool_id = $1 AND status = 'draft'", [toolId]);
    if (open) throw conflict("OPEN_DRAFT", `Version ${open.version} is still waiting for review`);
    const { rows: [tv] } = await c.query(
      `INSERT INTO tool_versions (tenant_id, tool_id, version, input_schema, changelog, created_by)
       VALUES ($1, $2, (SELECT max(version) + 1 FROM tool_versions WHERE tool_id = $2), $3, $4, $5) RETURNING id, version`,
      [tenant, toolId, JSON.stringify(v.input_schema), v.changelog, u.id],
    );
    await audit(c, tenant, u.id, "tool_version.propose", "tool_version", tv.id, null, { tool_id: toolId, version: tv.version, changelog: v.changelog });
    return { id: tv.id, version: tv.version, status: "draft" };
  });
}

const Review = z.object({ decision: z.enum(["approve", "reject"]) });

export async function reviewToolVersion(u: User, versionId: number, input: unknown) {
  const tenant = writeTenant(u, "prompts.review");
  const v = parse(Review, input);
  return tx(async (c) => {
    const { rows: [tv] } = await c.query("SELECT id, tool_id, version, status, created_by FROM tool_versions WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [versionId, tenant]);
    if (!tv) throw notFound("Tool version not found");
    if (tv.status !== "draft") throw conflict("NOT_DRAFT", "This version was already reviewed");
    if (tv.created_by === u.id) throw forbidden("You can't review your own change");
    const status = v.decision === "approve" ? "published" : "rejected";
    await c.query("UPDATE tool_versions SET status = $2, reviewed_by = $3 WHERE id = $1", [versionId, status, u.id]);
    if (status === "published") await c.query("UPDATE tools SET current_version = $2 WHERE id = $1", [tv.tool_id, tv.version]);
    await audit(c, tenant, u.id, `tool_version.${v.decision}`, "tool_version", versionId, null, { tool_id: tv.tool_id, version: tv.version });
    return { id: versionId, status };
  });
}

// ---------- secrets ----------

export async function listSecrets(u: User, url: URL) {
  const tenant = readTenant(u, url);
  return query(
    `SELECT s.id, s.name, '••••' || s.last4 AS masked, s.created_by, s.created_at,
       (SELECT array_agg(t.key ORDER BY t.key) FROM tools t WHERE t.secret_id = s.id) AS used_by
     FROM secrets s WHERE s.tenant_id = $1 ORDER BY s.name`,
    [tenant],
  );
}

const PutSecret = z.object({
  name: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/, "Use UPPER_SNAKE_CASE"),
  value: z.string().min(8, "Secret must be at least 8 characters").max(500),
});

/** Creates or rotates a secret. The value is encrypted (AES-256-GCM) and never returned. */
export async function putSecret(u: User, input: unknown) {
  const tenant = writeTenant(u, "secrets.manage");
  const v = parse(PutSecret, input);
  const sealed = seal(v.value, `${tenant}:${v.name}`);
  return tx(async (c) => {
    const { rows: [s] } = await c.query(
      `INSERT INTO secrets (tenant_id, name, ciphertext, iv, tag, last4, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, name) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, iv = EXCLUDED.iv, tag = EXCLUDED.tag, last4 = EXCLUDED.last4, created_by = EXCLUDED.created_by, created_at = now()
       RETURNING id, (xmax <> 0) AS rotated`,
      [tenant, v.name, sealed.ciphertext, sealed.iv, sealed.tag, v.value.slice(-4), u.id],
    );
    await audit(c, tenant, u.id, s.rotated ? "secret.rotate" : "secret.create", "secret", s.id, null, { name: v.name });
    return { id: s.id, name: v.name, masked: `••••${v.value.slice(-4)}`, rotated: s.rotated };
  });
}
