/** OpenAPI 3.1 description of the AgentSphere API, served at /api/openapi. */
type Op = { tag: string; summary: string; body?: Record<string, unknown>; params?: string[]; query?: string[]; auth?: "user" | "key" | "none"; responses?: Record<string, string>; stream?: boolean; idem?: boolean };

const obj = (props: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties: props, required });
const str = (extra: Record<string, unknown> = {}) => ({ type: "string", ...extra });
const int = { type: "integer" };

const ops: Record<string, Record<string, Op>> = {
  "/api/health": { get: { tag: "Platform", summary: "Liveness and readiness", auth: "none" } },
  "/api/demo-users": { get: { tag: "Platform", summary: "Demo accounts for the login page", auth: "none" } },
  "/api/me": { get: { tag: "Platform", summary: "Current user, tenant and permissions" } },
  "/api/tenants": { get: { tag: "Platform", summary: "Tenants visible to the caller (own tenant, or all for the platform admin)" } },
  "/api/users": { get: { tag: "Platform", summary: "Users of the tenant", query: ["tenant"] } },
  "/api/agents": {
    get: { tag: "Agents", summary: "List the tenant's agents" },
    post: { tag: "Agents", summary: "Create an agent with a v1 prompt draft", body: obj({ name: str(), description: str(), provider: str({ enum: ["groq", "mock"] }), max_steps: int, max_cost_usd: { type: "number" }, timeout_s: int, system_prompt: str() }, ["name", "system_prompt"]) },
  },
  "/api/agents/{id}": {
    get: { tag: "Agents", summary: "Agent with prompt versions, tool allowlist, sources and releases", params: ["id"] },
    patch: { tag: "Agents", summary: "Update agent settings (limited by the plan)", params: ["id"], body: obj({ name: str(), max_steps: int, max_cost_usd: { type: "number" }, provider: str() }) },
  },
  "/api/agents/{id}/tools": { put: { tag: "Agents", summary: "Replace the tool allowlist", params: ["id"], body: obj({ ids: { type: "array", items: int } }, ["ids"]) } },
  "/api/agents/{id}/sources": { put: { tag: "Agents", summary: "Replace the knowledge sources", params: ["id"], body: obj({ ids: { type: "array", items: int } }, ["ids"]) } },
  "/api/agents/{id}/prompts": { post: { tag: "Prompt versions", summary: "Create the next prompt draft", params: ["id"], body: obj({ system_prompt: str(), notes: str() }, ["system_prompt"]) } },
  "/api/agents/{id}/diff": { get: { tag: "Prompt versions", summary: "Sentence diff between two versions", params: ["id"], query: ["from", "to"] } },
  "/api/agents/{id}/releases": { post: { tag: "Prompt versions", summary: "Cut a release pinning the prompt and tool schema versions (owner)", params: ["id"], body: obj({ tag: str({ pattern: "^v\\d+\\.\\d+\\.\\d+$" }), notes: str() }, ["tag"]) } },
  "/api/prompts/{id}": { patch: { tag: "Prompt versions", summary: "Edit a draft", params: ["id"], body: obj({ system_prompt: str(), notes: str() }, ["system_prompt"]) } },
  "/api/prompts/{id}/submit": { post: { tag: "Prompt versions", summary: "Submit a draft for review", params: ["id"] } },
  "/api/prompts/{id}/review": { post: { tag: "Prompt versions", summary: "Approve (publish) or reject; reviewer must not be the author", params: ["id"], body: obj({ decision: str({ enum: ["approve", "reject"] }), note: str() }, ["decision"]) } },
  "/api/playground": { post: { tag: "Provider gateway", summary: "Stream a preview completion (server-sent events: meta, token, done)", stream: true, body: obj({ system_prompt: str(), message: str(), provider: str({ enum: ["groq", "mock"] }) }, ["system_prompt", "message"]) } },
  "/api/providers": { get: { tag: "Provider gateway", summary: "Provider health, pricing and configuration" } },
  "/api/providers/{name}": { patch: { tag: "Provider gateway", summary: "Simulate an outage (platform admin)", params: ["name"], body: obj({ forced_outage: { type: "boolean" } }, ["forced_outage"]) } },
  "/api/tools": { get: { tag: "Tools", summary: "Tool registry with current schema, versions and masked credentials" } },
  "/api/tools/{id}": { patch: { tag: "Tools", summary: "Update description, enabled, approval requirement or credential", params: ["id"], body: obj({ description: str(), enabled: { type: "boolean" }, requires_approval: { type: "boolean" }, secret_id: int }) } },
  "/api/tools/{id}/versions": { post: { tag: "Tools", summary: "Propose a new input schema version", params: ["id"], body: obj({ input_schema: { type: "object" }, changelog: str() }, ["input_schema", "changelog"]) } },
  "/api/tool-versions/{id}/review": { post: { tag: "Tools", summary: "Publish or reject a schema version (owner, not the author)", params: ["id"], body: obj({ decision: str({ enum: ["approve", "reject"] }) }, ["decision"]) } },
  "/api/secrets": {
    get: { tag: "Tools", summary: "List secrets (masked)" },
    put: { tag: "Tools", summary: "Create or rotate an encrypted secret (owner)", body: obj({ name: str(), value: str() }, ["name", "value"]) },
  },
  "/api/knowledge": {
    get: { tag: "Knowledge", summary: "Sources with documents and ingestion status" },
    post: { tag: "Knowledge", summary: "Create a source", body: obj({ name: str(), description: str() }, ["name"]) },
  },
  "/api/knowledge/{id}/documents": { post: { tag: "Knowledge", summary: "Upload a .txt/.md/.csv/.json file (multipart field file); validates, chunks, embeds", params: ["id"], body: { multipart: true } } },
  "/api/documents/{id}": {
    get: { tag: "Knowledge", summary: "Chunks of a document", params: ["id"] },
    delete: { tag: "Knowledge", summary: "Delete a document", params: ["id"] },
  },
  "/api/documents/{id}/reindex": { post: { tag: "Knowledge", summary: "Rebuild chunks (repeatable)", params: ["id"] } },
  "/api/knowledge/search": { post: { tag: "Knowledge", summary: "Tenant-scoped vector search", body: obj({ query: str(), source_ids: { type: "array", items: int }, k: int }, ["query"]) } },
  "/api/runs": {
    get: { tag: "Runs", summary: "List runs", query: ["status", "agent", "page", "limit"] },
    post: { tag: "Runs", summary: "Start an agent run (202); the engine continues after the response", idem: true, body: obj({ agent_id: int, input: str() }, ["agent_id", "input"]) },
  },
  "/api/runs/{id}": { get: { tag: "Runs", summary: "Run with full trace and approvals", params: ["id"] } },
  "/api/runs/{id}/events": { get: { tag: "Runs", summary: "Live trace as server-sent events (step, status)", params: ["id"], stream: true } },
  "/api/runs/{id}/cancel": { post: { tag: "Runs", summary: "Cancel a running or paused run", params: ["id"] } },
  "/api/runs/{id}/retry": { post: { tag: "Runs", summary: "Retry a run that failed on a transient cause, or resume a stuck one", params: ["id"] } },
  "/api/approvals": { get: { tag: "Approvals", summary: "Approval queue", query: ["status"] } },
  "/api/approvals/{id}": { post: { tag: "Approvals", summary: "Approve or reject (not by the run's starter); resumes the run", params: ["id"], body: obj({ decision: str({ enum: ["approve", "reject"] }), note: str() }, ["decision"]) } },
  "/api/workflows": {
    get: { tag: "Workflows", summary: "Workflows with steps and recent runs" },
    post: { tag: "Workflows", summary: "Create a workflow (agent / approval / tool steps)", body: obj({ name: str(), steps: { type: "array", items: { type: "object" } } }, ["name", "steps"]) },
  },
  "/api/workflows/{id}/runs": { post: { tag: "Workflows", summary: "Start a workflow run", params: ["id"], body: obj({ input: str() }, ["input"]) } },
  "/api/workflow-runs/{id}": { get: { tag: "Workflows", summary: "Workflow run state", params: ["id"] } },
  "/api/usage": { get: { tag: "Usage & billing", summary: "Quota, daily usage, by agent and provider, invoice preview" } },
  "/api/billing/plan": { put: { tag: "Usage & billing", summary: "Change plan (simulated)", body: obj({ plan_id: str() }, ["plan_id"]) } },
  "/api/billing/invoices": { post: { tag: "Usage & billing", summary: "Issue the month's simulated invoice (once per month)", body: obj({ period: str({ pattern: "^\\d{4}-\\d{2}$" }) }, ["period"]) } },
  "/api/keys": {
    get: { tag: "API keys", summary: "List API keys" },
    post: { tag: "API keys", summary: "Create a scoped key (shown once)", body: obj({ name: str(), scopes: { type: "array", items: str({ enum: ["agents:run", "knowledge:read", "usage:read"] }) } }, ["name", "scopes"]) },
  },
  "/api/keys/{id}": { delete: { tag: "API keys", summary: "Revoke a key", params: ["id"] } },
  "/api/v1/agents/{id}/run": { post: { tag: "Public API", summary: "Run an agent and wait for the result (scope agents:run)", auth: "key", idem: true, params: ["id"], body: obj({ input: str() }, ["input"]) } },
  "/api/v1/knowledge/search": { post: { tag: "Public API", summary: "Search the key's tenant knowledge (scope knowledge:read)", auth: "key", body: obj({ query: str(), k: int }, ["query"]) } },
  "/api/v1/usage": { get: { tag: "Public API", summary: "Usage against quota (scope usage:read)", auth: "key" } },
  "/api/audit": { get: { tag: "Audit", summary: "Audit log (owner, auditor, admin)", query: ["entity", "page", "limit"] } },
  "/api/security-events": { get: { tag: "Audit", summary: "Security events", query: ["page", "limit"] } },
  "/api/ops": { get: { tag: "Ops", summary: "Platform health and computed incident alerts (admin)" } },
  "/api/tenants/{id}": { patch: { tag: "Ops", summary: "Suspend or reactivate a tenant (admin)", params: ["id"], body: obj({ status: str({ enum: ["active", "suspended"] }) }, ["status"]) } },
};

export function openapi() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [path, methods] of Object.entries(ops)) {
    paths[path] = {};
    for (const [m, o] of Object.entries(methods)) {
      const parameters = [
        ...(o.params ?? []).map((p) => ({ name: p, in: "path", required: true, schema: p === "name" ? str() : int })),
        ...(o.query ?? []).map((q) => ({ name: q, in: "query", required: q === "from" || q === "to", schema: str() })),
        ...(o.idem ? [{ name: "Idempotency-Key", in: "header", required: false, schema: str({ maxLength: 100 }) }] : []),
        ...((o.auth ?? "user") === "user" ? [{ name: "x-demo-user", in: "header", required: true, schema: str(), description: "Demo user id (e.g. ben, omar, olivia)" }] : []),
      ];
      paths[path][m] = {
        tags: [o.tag],
        summary: o.summary,
        ...(parameters.length ? { parameters } : {}),
        ...(o.auth === "key" ? { security: [{ apiKey: [] }] } : {}),
        ...(o.body
          ? { requestBody: { required: true, content: (o.body as { multipart?: boolean }).multipart ? { "multipart/form-data": { schema: obj({ file: str({ format: "binary" }) }, ["file"]) } } : { "application/json": { schema: o.body } } } }
          : {}),
        responses: {
          [m === "post" && /create|Cut|Start|Upload|Issue/.test(o.summary) ? "201" : "200"]: { description: "OK", content: o.stream ? { "text/event-stream": {} } : { "application/json": {} } },
          "400": { $ref: "#/components/responses/Error" },
          "401": { $ref: "#/components/responses/Error" },
          "403": { $ref: "#/components/responses/Error" },
          "404": { $ref: "#/components/responses/Error" },
        },
      };
    }
  }
  return {
    openapi: "3.1.0",
    info: { title: "AgentSphere API", version: "1.0.0", description: "Multi-tenant AI agent, knowledge and workflow platform. Every error has the shape { error: { code, message, request_id } } and every response carries x-request-id." },
    servers: [{ url: "/" }],
    components: {
      securitySchemes: { apiKey: { type: "http", scheme: "bearer", description: "Tenant API key: ask_…" } },
      responses: { Error: { description: "Error", content: { "application/json": { schema: obj({ error: obj({ code: str(), message: str(), request_id: str() }) }) } } } },
    },
    paths,
  };
}
