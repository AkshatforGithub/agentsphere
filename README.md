# AgentSphere

**Live:** https://agentsphere-three.vercel.app

A multi-tenant platform where organizations build AI agents, version their prompts, register tools, upload knowledge, chain agents into workflows, and keep every run within its tenant's limits and permissions.

The engine treats model output as untrusted. Every tool call is checked against the agent's allowlist and the tool's published JSON schema. Retrieval is always filtered by tenant. Secrets are encrypted and redacted from output. Each run is bounded by steps, time and cost. Side-effect tools wait for a human approval from someone other than the person who started the run.

Built with Next.js (App Router, TypeScript, Tailwind), PostgreSQL with pgvector (Neon) through `pg`, and the AI SDK with Groq.

## Run locally

```bash
npm install
cp .env.example .env.local      # set DATABASE_URL and SECRET_KEY (and GROQ_API_KEY for a hosted model)
npm run db:setup                # creates the schema, loads demo data, encrypts demo secrets, indexes documents
npm run dev                     # http://localhost:3000
```

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (the database needs the `vector` extension) |
| `SECRET_KEY` | 64 hex characters (`openssl rand -hex 32`); AES-256-GCM key for tool secrets |
| `GROQ_API_KEY` | Optional. Agents set to the `groq` provider use it; without it they fall back to the built-in `mock` planner |
| `GROQ_MODEL` | Optional, default `openai/gpt-oss-120b` |

`npm run db:setup` also resets the demo data at any time.

## Demo accounts

Open `/login` and pick a person. The choice is kept in the browser and sent as the `x-demo-user` header. The API enforces every rule for that user's role and tenant.

| User | Tenant | Role | Can do |
|---|---|---|---|
| Olivia Hart | Acme Support (Pro) | Owner | Review and publish prompts and tool schemas, approve actions, secrets, API keys, plan and invoices |
| Ben Okafor | Acme Support | AI builder | Agents, prompt drafts, tool allowlists, tools, knowledge, playground |
| Omar Haddad | Acme Support | Workflow operator | Run agents and workflows, approve actions started by others, cancel runs |
| Ada Lindqvist | Acme Support | Auditor | Read-only: runs and traces, audit log, security events |
| Grace Moreau, Gus Tanaka | Globex Legal (Free) | Owner, builder | The same, in a second tenant whose data Acme never sees |
| Pat Rivera | Platform | Admin | Provider health and outage simulation, tenant kill switch, alerts and runbooks, read-only view of any tenant |

## Walkthrough

**Build and publish an agent**
1. Ben: *Agents → Support Triage*. Edit the v3 draft (the diff against the published version updates as you type), try it in the playground, then submit it for review.
2. Olivia: open the same agent and click *Approve & publish*. The author can't approve their own version. Publishing archives the previous version and pins the new one; a release records the prompt and tool schema versions.
3. On the same page: the tool allowlist, the knowledge sources the agent may search, and the execution limits (steps, cost cap, time limit, all capped by the plan).

**Run with approval**
1. Omar: *Runs* → choose Support Triage and the example "My email is jane@northwind.test … send me a written confirmation by email".
2. The trace streams live: each model step with provider, tokens and latency, then each tool call with its validated input and result.
3. When the agent wants `send_email`, the run pauses. Omar can't approve his own run.
4. Olivia: *Approvals* → Approve (or Reject with a note). The email is sent once and the agent finishes its answer.

**Workflows**: *Workflows → VIP escalation* runs Support Triage, waits for a lead's sign-off, then opens a high-priority ticket with the agent's summary. The builder creates new workflows from agent, approval and tool steps.

**Knowledge**: upload `.txt`, `.md`, `.csv` or `.json` (up to 200 KB). Each file is validated, split into overlapping chunks, embedded and indexed (status `pending → indexed / failed`). Re-uploading the same content is detected by hash; re-indexing replaces the chunks. Passages that look like prompt injection (see `forum-post-118.txt` in *Community*) are flagged and withheld from agents.

**Tools**: versioned input schemas (a builder proposes, an owner publishes), approval flags, and credentials picked from encrypted secrets, which are only ever shown masked.

**Usage & billing**: tokens, runs and cost against the plan quota, a 14-day chart, breakdowns by agent and provider, plan changes (a downgrade below current usage is refused) and simulated monthly invoices.

**Operations** (Pat): provider health with a *Simulate outage* switch (Groq agents then fall back to the mock provider). Alerts are computed from live data (provider failures, token spikes, runaway runs, cross-tenant attempts, blocked tools, injected content, stuck runs), each with a runbook. A tenant can be suspended, which stops its runs at the next step.

## How the guarantees are kept

- **Tenant isolation**: every query filters by the caller's tenant. Child tables use composite `(tenant_id, id)` foreign keys, so a row can't reference another tenant's agent, tool or document. Vector search filters by tenant and by the agent's sources before ranking. A cross-tenant lookup returns 404 and records a security event.
- **Untrusted model output**: the model must answer with a JSON action (`tool` or `final`) parsed with zod. Malformed output gets one repair attempt, then the run fails safely. A tool outside the allowlist is blocked and logged, whatever the prompt says. Arguments are validated against the published schema. The same call repeated three times trips the loop guard.
- **Limits**: before each model call the engine checks cancellation, the deadline, the step budget, the run's cost cap, the tenant's monthly tokens and daily runs, and suspension. Usage is written in the same transaction as the step.
- **Idempotency**: tool actions use a `run:{id}:step:{n}` key with a unique constraint, so a retried step never sends twice. Run creation accepts an `Idempotency-Key`; replaying it returns the original run. Approval decisions lock the row, so a second decision is refused.
- **Secrets**: AES-256-GCM, bound to tenant and name. Plaintext is only decrypted inside a tool handler. Known secret values and key-like patterns are redacted from tool results and answers.
- **Execution**: runs advance after the response with a lease lock (`locked_until`), so two workers never advance the same run. A failed provider call is retried, then falls back to the next provider; runs that failed for a transient reason can be retried.

## Public API with keys

Olivia: *API keys → New key* with scopes `agents:run`, `knowledge:read`, `usage:read`. The key (`ask_…`) is shown once and stored as a SHA-256 hash.

```bash
curl -X POST localhost:3000/api/v1/agents/2/run \
  -H "Authorization: Bearer ask_…" -H "Idempotency-Key: calc-1" \
  -H 'content-type: application/json' -d '{"input":"What is 1250 * 0.18 + 99?"}'

curl -X POST localhost:3000/api/v1/knowledge/search -H "Authorization: Bearer ask_…" \
  -H 'content-type: application/json' -d '{"query":"refund window"}'

curl localhost:3000/api/v1/usage -H "Authorization: Bearer ask_…"
```

The full reference is at `/docs` in the app and as OpenAPI 3.1 JSON at `/api/openapi`.

## API (console)

All routes take and return JSON, need the `x-demo-user` header, and return errors as `{ "error": { "code", "message", "request_id" } }`. Lists accept `page` and `limit`.

| Method | Route | |
|---|---|---|
| GET/POST | `/api/agents` | list, create |
| GET/PATCH | `/api/agents/:id` | detail with versions; limits, provider |
| PUT | `/api/agents/:id/tools`, `/api/agents/:id/sources` | allowlist, knowledge sources |
| POST | `/api/agents/:id/prompts` | new draft (versions come with the agent detail) |
| GET | `/api/agents/:id/diff?from=&to=` | diff between two versions |
| POST | `/api/agents/:id/releases` | snapshot the published prompt and tool schema versions |
| PATCH | `/api/prompts/:id` | edit a draft |
| POST | `/api/prompts/:id/submit`, `/api/prompts/:id/review` | `{ decision: approve \| reject, note? }` |
| GET | `/api/tools` · PATCH `/api/tools/:id` | registry; enable, approval flag, credential |
| POST | `/api/tools/:id/versions`, `/api/tool-versions/:id/review` | propose and review schemas |
| GET/PUT | `/api/secrets` | masked list; create or rotate `{ name, value }` |
| GET/POST | `/api/knowledge` | sources with documents; create source |
| POST | `/api/knowledge/:id/documents` | multipart upload `file` |
| GET/DELETE | `/api/documents/:id` · POST `/api/documents/:id/reindex` | chunks, delete, re-index |
| POST | `/api/knowledge/search` | `{ query }` |
| GET/POST | `/api/runs` | list (`status=`, `agent=`); start `{ agent_id, input }` + optional `Idempotency-Key` |
| GET | `/api/runs/:id` · `/api/runs/:id/events` | trace; live server-sent events |
| POST | `/api/runs/:id/cancel`, `/api/runs/:id/retry` | |
| GET | `/api/approvals` · POST `/api/approvals/:id` | `{ decision: approve \| reject, note? }` |
| GET/POST | `/api/workflows` · POST `/api/workflows/:id/runs` · GET `/api/workflow-runs/:id` | |
| POST | `/api/playground` | stream a reply from a prompt version |
| GET/POST | `/api/keys` · DELETE `/api/keys/:id` | |
| GET | `/api/usage` · PUT `/api/billing/plan` · POST `/api/billing/invoices` | |
| GET | `/api/providers` · PATCH `/api/providers/:name` | health; `{ forced_outage: true \| false }` (admin) |
| GET | `/api/ops` · PATCH `/api/tenants/:id` | alerts; `{ status: active \| suspended }` (admin) |
| GET | `/api/audit`, `/api/security-events`, `/api/me`, `/api/demo-users`, `/api/health` | |

## Tests

```bash
npm test            # vitest against the database in DATABASE_URL (resets it)
```

| File | Covers |
|---|---|
| `tests/agents.test.ts` | roles, four-eyes prompt review, publish/archive, diff, releases, limits capped by plan |
| `tests/tools.test.ts` | schema checks, argument validation, versions, owner-only approval flag, encrypted and masked secrets |
| `tests/knowledge.test.ts` | file validation, chunking, dedupe, re-index, injection flagging, cross-tenant search returns nothing |
| `tests/gateway.test.ts` | retry, timeout, fallback on outage, health, streaming |
| `tests/engine.test.ts` | allowlist block, schema rejection, malformed output, loop guard, step and cost caps, quota, suspension, approval pause and resume, idempotent tool actions, cancel, redaction |
| `tests/keys.test.ts` | key shown once, hash storage, scopes, revocation, tenant binding |
| `tests/workflows.test.ts` | definition validation, agent → approval → tool runs once, rejection fails the workflow |
| `tests/billing.test.ts` | usage summary, plan change rules, idempotent invoices |
| `tests/ops.test.ts` | alerts, outage switch, kill switch, admin-only actions |
| `tests/openapi.test.ts` | every route is documented |

## Project layout

```
app/(app)/*          screens (home, agents, runs, approvals, workflows, knowledge, tools, usage, keys, audit, ops, docs)
app/api/*            route handlers (thin: parse, call a service, return JSON)
lib/services/*       business logic per module
lib/agents/*         engine, provider gateway, action protocol, tools, mock planner
lib/knowledge/*      validation, chunking, embedding, indexing, tenant-scoped search
lib/security/*       encryption, injection scan, redaction
lib/permissions.ts   role → permission table shared by API and UI
db/schema.sql        tables, constraints, pgvector index      db/seed.sql  demo data
```
