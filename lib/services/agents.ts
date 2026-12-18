import { z } from "zod";
import { query, tx } from "../db";
import { readTenant, writeTenant } from "../access";
import { audit } from "../audit";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import { pgCode, UNIQUE } from "../pg-errors";
import { parse } from "../validate";
import { lineDiff } from "../diff";
import type { User } from "../user";

const settings = {
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(300).default(""),
  provider: z.enum(["groq", "mock"]).default("groq"),
  max_steps: z.number().int().min(1).max(20).default(6),
  max_cost_usd: z.number().positive().max(1).default(0.02),
  timeout_s: z.number().int().min(5).max(300).default(60),
};
const CreateAgent = z.object({ ...settings, system_prompt: z.string().trim().min(10).max(8000) });
const UpdateAgent = z.object(settings).partial();

async function planLimits(tenantId: string) {
  const [p] = await query<{ max_steps: number; max_cost_per_run: number }>(
    "SELECT p.max_steps, p.max_cost_per_run::float8 AS max_cost_per_run FROM tenants t JOIN plans p ON p.id = t.plan_id WHERE t.id = $1",
    [tenantId],
  );
  return p;
}

async function checkLimits(tenantId: string, v: { max_steps?: number; max_cost_usd?: number }) {
  const p = await planLimits(tenantId);
  if (v.max_steps !== undefined && v.max_steps > p.max_steps) throw badRequest(`Your plan allows at most ${p.max_steps} steps per run`);
  if (v.max_cost_usd !== undefined && v.max_cost_usd > p.max_cost_per_run) throw badRequest(`Your plan allows at most $${p.max_cost_per_run} per run`);
}

export async function listAgents(u: User, url: URL) {
  const tenant = readTenant(u, url);
  return query(
    `SELECT a.id, a.name, a.description, a.provider, a.max_steps, a.max_cost_usd::float8 AS max_cost_usd, a.timeout_s, a.published_version, a.status,
       (SELECT max(version) FROM prompt_versions p WHERE p.agent_id = a.id) AS latest_version,
       (SELECT count(*)::int FROM prompt_versions p WHERE p.agent_id = a.id AND p.status = 'in_review') AS in_review,
       (SELECT count(*)::int FROM runs r WHERE r.agent_id = a.id) AS runs,
       (SELECT array_agg(t.key ORDER BY t.key) FROM agent_tools x JOIN tools t ON t.id = x.tool_id WHERE x.agent_id = a.id) AS tools
     FROM agents a WHERE a.tenant_id = $1 ORDER BY a.id`,
    [tenant],
  );
}

export async function getAgent(u: User, url: URL, id: number) {
  const tenant = readTenant(u, url);
  const [agent] = await query<{ id: number; name: string; provider: string; published_version: number | null; [k: string]: unknown }>(
    "SELECT id, name, description, provider, max_steps, max_cost_usd::float8 AS max_cost_usd, timeout_s, published_version, status, created_by, created_at FROM agents WHERE id = $1 AND tenant_id = $2",
    [id, tenant],
  );
  if (!agent) throw notFound("Agent not found");
  const [prompts, tools, sources, releases] = await Promise.all([
    query("SELECT id, version, system_prompt, notes, status, created_by, reviewed_by, review_note, created_at, published_at FROM prompt_versions WHERE agent_id = $1 AND tenant_id = $2 ORDER BY version DESC", [id, tenant]),
    query(
      "SELECT t.id, t.key, t.name, t.side_effect, t.requires_approval, t.enabled, (x.agent_id IS NOT NULL) AS allowed FROM tools t LEFT JOIN agent_tools x ON x.tool_id = t.id AND x.agent_id = $1 WHERE t.tenant_id = $2 ORDER BY t.id",
      [id, tenant],
    ),
    query(
      "SELECT k.id, k.name, (x.agent_id IS NOT NULL) AS attached, (SELECT count(*)::int FROM documents d WHERE d.source_id = k.id) AS documents FROM knowledge_sources k LEFT JOIN agent_sources x ON x.source_id = k.id AND x.agent_id = $1 WHERE k.tenant_id = $2 ORDER BY k.id",
      [id, tenant],
    ),
    query("SELECT id, tag, prompt_version, tool_versions, notes, created_by, created_at FROM releases WHERE agent_id = $1 AND tenant_id = $2 ORDER BY id DESC", [id, tenant]),
  ]);
  return { ...agent, prompts, tools, sources, releases };
}

export async function createAgent(u: User, input: unknown) {
  const tenant = writeTenant(u, "agents.edit");
  const v = parse(CreateAgent, input);
  await checkLimits(tenant, v);
  try {
    return await tx(async (c) => {
      const { rows: [a] } = await c.query(
        "INSERT INTO agents (tenant_id, name, description, provider, max_steps, max_cost_usd, timeout_s, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, name",
        [tenant, v.name, v.description, v.provider, v.max_steps, v.max_cost_usd, v.timeout_s, u.id],
      );
      await c.query("INSERT INTO prompt_versions (tenant_id, agent_id, version, system_prompt, notes, created_by) VALUES ($1, $2, 1, $3, 'Initial draft', $4)", [tenant, a.id, v.system_prompt, u.id]);
      await audit(c, tenant, u.id, "agent.create", "agent", a.id, null, v);
      return { id: Number(a.id), name: a.name };
    });
  } catch (e) {
    if (pgCode(e) === UNIQUE) throw conflict("DUPLICATE", "An agent with this name already exists");
    throw e;
  }
}

export async function updateAgent(u: User, id: number, input: unknown) {
  const tenant = writeTenant(u, "agents.edit");
  const v = parse(UpdateAgent, input);
  if (!Object.keys(v).length) throw badRequest("Nothing to update");
  await checkLimits(tenant, v);
  return tx(async (c) => {
    const { rows: [before] } = await c.query("SELECT name, description, provider, max_steps, max_cost_usd::float8 AS max_cost_usd, timeout_s FROM agents WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [id, tenant]);
    if (!before) throw notFound("Agent not found");
    const keys = Object.keys(v) as (keyof typeof v)[];
    await c.query(
      `UPDATE agents SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(", ")} WHERE id = $1 AND tenant_id = $2`,
      [id, tenant, ...keys.map((k) => v[k])],
    );
    await audit(c, tenant, u.id, "agent.update", "agent", id, before, v);
    return { id, ...v };
  });
}

const IdList = z.object({ ids: z.array(z.number().int().positive()).max(50) });

/** Replaces the agent's tool allowlist. Only tools of the same tenant can be added (also enforced by composite FKs). */
export async function setAgentTools(u: User, id: number, input: unknown) {
  const tenant = writeTenant(u, "agents.edit");
  const { ids } = parse(IdList, input);
  return tx(async (c) => {
    const { rows: [a] } = await c.query("SELECT id FROM agents WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [id, tenant]);
    if (!a) throw notFound("Agent not found");
    const { rows: ok } = await c.query("SELECT id, key FROM tools WHERE tenant_id = $1 AND id = ANY($2)", [tenant, ids]);
    if (ok.length !== new Set(ids).size) throw notFound("Tool not found");
    const { rows: before } = await c.query("SELECT t.key FROM agent_tools x JOIN tools t ON t.id = x.tool_id WHERE x.agent_id = $1", [id]);
    await c.query("DELETE FROM agent_tools WHERE agent_id = $1", [id]);
    for (const t of ok) await c.query("INSERT INTO agent_tools (tenant_id, agent_id, tool_id) VALUES ($1, $2, $3)", [tenant, id, t.id]);
    await audit(c, tenant, u.id, "agent.tools", "agent", id, before.map((r) => r.key), ok.map((r) => r.key));
    return { id, tools: ok.map((r) => r.key).sort() };
  });
}

export async function setAgentSources(u: User, id: number, input: unknown) {
  const tenant = writeTenant(u, "agents.edit");
  const { ids } = parse(IdList, input);
  return tx(async (c) => {
    const { rows: [a] } = await c.query("SELECT id FROM agents WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [id, tenant]);
    if (!a) throw notFound("Agent not found");
    const { rows: ok } = await c.query("SELECT id, name FROM knowledge_sources WHERE tenant_id = $1 AND id = ANY($2)", [tenant, ids]);
    if (ok.length !== new Set(ids).size) throw notFound("Knowledge source not found");
    await c.query("DELETE FROM agent_sources WHERE agent_id = $1", [id]);
    for (const s of ok) await c.query("INSERT INTO agent_sources (tenant_id, agent_id, source_id) VALUES ($1, $2, $3)", [tenant, id, s.id]);
    await audit(c, tenant, u.id, "agent.sources", "agent", id, null, ok.map((r) => r.name));
    return { id, sources: ok.map((r) => r.name) };
  });
}

// ---------- prompt versions ----------

const Draft = z.object({ system_prompt: z.string().trim().min(10).max(8000), notes: z.string().trim().max(300).default("") });

export async function createPromptDraft(u: User, agentId: number, input: unknown) {
  const tenant = writeTenant(u, "prompts.edit");
  const v = parse(Draft, input);
  return tx(async (c) => {
    const { rows: [a] } = await c.query("SELECT id FROM agents WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [agentId, tenant]);
    if (!a) throw notFound("Agent not found");
    const { rows: [open] } = await c.query("SELECT version FROM prompt_versions WHERE agent_id = $1 AND status IN ('draft', 'in_review')", [agentId]);
    if (open) throw conflict("OPEN_DRAFT", `Version ${open.version} is still a draft or in review`);
    const { rows: [p] } = await c.query(
      `INSERT INTO prompt_versions (tenant_id, agent_id, version, system_prompt, notes, created_by)
       VALUES ($1, $2, (SELECT coalesce(max(version), 0) + 1 FROM prompt_versions WHERE agent_id = $2), $3, $4, $5) RETURNING id, version, status`,
      [tenant, agentId, v.system_prompt, v.notes, u.id],
    );
    await audit(c, tenant, u.id, "prompt.draft", "prompt_version", p.id, null, { agent_id: agentId, version: p.version });
    return { id: Number(p.id), version: p.version, status: p.status };
  });
}

export async function editPromptDraft(u: User, promptId: number, input: unknown) {
  const tenant = writeTenant(u, "prompts.edit");
  const v = parse(Draft, input);
  return tx(async (c) => {
    const { rows: [p] } = await c.query("SELECT id, status, system_prompt FROM prompt_versions WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [promptId, tenant]);
    if (!p) throw notFound("Prompt version not found");
    if (p.status !== "draft") throw conflict("NOT_DRAFT", "Only drafts can be edited; published versions are immutable");
    await c.query("UPDATE prompt_versions SET system_prompt = $2, notes = $3 WHERE id = $1", [promptId, v.system_prompt, v.notes]);
    await audit(c, tenant, u.id, "prompt.edit", "prompt_version", promptId, { system_prompt: p.system_prompt }, { system_prompt: v.system_prompt });
    return { id: promptId, status: "draft" };
  });
}

export async function submitPrompt(u: User, promptId: number) {
  const tenant = writeTenant(u, "prompts.edit");
  return tx(async (c) => {
    const { rows: [p] } = await c.query(
      "UPDATE prompt_versions SET status = 'in_review' WHERE id = $1 AND tenant_id = $2 AND status = 'draft' RETURNING id, version",
      [promptId, tenant],
    );
    if (!p) throw conflict("NOT_DRAFT", "Only a draft can be submitted for review");
    await audit(c, tenant, u.id, "prompt.submit", "prompt_version", promptId);
    return { id: promptId, status: "in_review" };
  });
}

const Review = z.object({ decision: z.enum(["approve", "reject"]), note: z.string().trim().max(300).default("") });

/**
 * Behavior-changing prompt updates need a second person: the reviewer must hold prompts.review and must not
 * be the author. Approving publishes the version and archives the previous one in the same transaction.
 */
export async function reviewPrompt(u: User, promptId: number, input: unknown) {
  const tenant = writeTenant(u, "prompts.review");
  const v = parse(Review, input);
  return tx(async (c) => {
    const { rows: [p] } = await c.query("SELECT id, agent_id, version, status, created_by FROM prompt_versions WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [promptId, tenant]);
    if (!p) throw notFound("Prompt version not found");
    if (p.status !== "in_review") throw conflict("NOT_IN_REVIEW", "This version is not waiting for review");
    if (p.created_by === u.id) throw forbidden("You can't review your own prompt change");
    if (v.decision === "reject") {
      await c.query("UPDATE prompt_versions SET status = 'rejected', reviewed_by = $2, review_note = $3 WHERE id = $1", [promptId, u.id, v.note]);
      await audit(c, tenant, u.id, "prompt.reject", "prompt_version", promptId, null, { note: v.note });
      return { id: promptId, status: "rejected" };
    }
    await c.query("SELECT id FROM agents WHERE id = $1 FOR UPDATE", [p.agent_id]);
    await c.query("UPDATE prompt_versions SET status = 'archived' WHERE agent_id = $1 AND status = 'published'", [p.agent_id]);
    await c.query("UPDATE prompt_versions SET status = 'published', reviewed_by = $2, review_note = $3, published_at = now() WHERE id = $1", [promptId, u.id, v.note]);
    const { rows: [before] } = await c.query("SELECT published_version FROM agents WHERE id = $1", [p.agent_id]);
    await c.query("UPDATE agents SET published_version = $2 WHERE id = $1", [p.agent_id, p.version]);
    await audit(c, tenant, u.id, "prompt.publish", "prompt_version", promptId, { published_version: before.published_version }, { published_version: p.version });
    return { id: promptId, status: "published", version: p.version };
  });
}

export async function promptDiff(u: User, url: URL, agentId: number, from: number, to: number) {
  const tenant = readTenant(u, url);
  const rows = await query<{ version: number; system_prompt: string }>(
    "SELECT version, system_prompt FROM prompt_versions WHERE agent_id = $1 AND tenant_id = $2 AND version = ANY($3)",
    [agentId, tenant, [from, to]],
  );
  const a = rows.find((r) => r.version === from);
  const b = rows.find((r) => r.version === to);
  if (!a || !b) throw notFound("Prompt version not found");
  return { from, to, lines: lineDiff(a.system_prompt, b.system_prompt) };
}

const Release = z.object({ tag: z.string().regex(/^v\d+\.\d+\.\d+$/, "Use a semantic version like v1.2.0"), notes: z.string().trim().max(300).default("") });

/** A release pins the published prompt and the current version of every allowlisted tool schema. */
export async function createRelease(u: User, agentId: number, input: unknown) {
  const tenant = writeTenant(u, "prompts.review");
  const v = parse(Release, input);
  try {
    return await tx(async (c) => {
      const { rows: [a] } = await c.query("SELECT id, published_version FROM agents WHERE id = $1 AND tenant_id = $2", [agentId, tenant]);
      if (!a) throw notFound("Agent not found");
      if (!a.published_version) throw conflict("NOT_PUBLISHED", "Publish a prompt version before cutting a release");
      const { rows: tools } = await c.query("SELECT t.key, t.current_version FROM agent_tools x JOIN tools t ON t.id = x.tool_id WHERE x.agent_id = $1 ORDER BY t.key", [agentId]);
      const toolVersions = Object.fromEntries(tools.map((t) => [t.key, t.current_version]));
      const { rows: [r] } = await c.query(
        "INSERT INTO releases (tenant_id, agent_id, tag, prompt_version, tool_versions, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
        [tenant, agentId, v.tag, a.published_version, JSON.stringify(toolVersions), v.notes, u.id],
      );
      await audit(c, tenant, u.id, "release.create", "release", r.id, null, { tag: v.tag, prompt_version: a.published_version, tool_versions: toolVersions });
      return { id: Number(r.id), tag: v.tag, prompt_version: a.published_version, tool_versions: toolVersions };
    });
  } catch (e) {
    if (pgCode(e) === UNIQUE) throw conflict("DUPLICATE_TAG", "This release tag already exists");
    throw e;
  }
}
