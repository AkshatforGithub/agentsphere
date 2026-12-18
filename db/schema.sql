-- AgentSphere schema. Re-runnable: drops and recreates everything.
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public;
CREATE EXTENSION IF NOT EXISTS vector;

-- ---------- tenants, plans, users ----------
CREATE TABLE plans (
  id text PRIMARY KEY,
  name text NOT NULL,
  price_cents int NOT NULL CHECK (price_cents >= 0),
  monthly_tokens int NOT NULL CHECK (monthly_tokens > 0),
  runs_per_day int NOT NULL CHECK (runs_per_day > 0),
  max_cost_per_run numeric(10,4) NOT NULL CHECK (max_cost_per_run > 0),
  max_steps int NOT NULL CHECK (max_steps BETWEEN 1 AND 20)
);

CREATE TABLE tenants (
  id text PRIMARY KEY,
  name text NOT NULL,
  plan_id text NOT NULL REFERENCES plans(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id text PRIMARY KEY,
  name text NOT NULL,
  title text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'builder', 'operator', 'auditor', 'admin')),
  tenant_id text REFERENCES tenants(id),
  CHECK ((role = 'admin') = (tenant_id IS NULL))
);

-- ---------- secrets and API keys ----------
CREATE TABLE secrets (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL CHECK (name ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  ciphertext text NOT NULL,
  iv text NOT NULL,
  tag text NOT NULL,
  last4 text NOT NULL,
  created_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  UNIQUE (id, tenant_id)
);

CREATE TABLE api_keys (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['agents:run', 'knowledge:read', 'usage:read']),
  created_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

-- ---------- tools ----------
CREATE TABLE tools (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  name text NOT NULL,
  description text NOT NULL,
  handler text NOT NULL CHECK (handler IN ('calculator', 'knowledge_search', 'weather_lookup', 'crm_lookup', 'create_ticket', 'send_email')),
  side_effect boolean NOT NULL DEFAULT false,
  requires_approval boolean NOT NULL DEFAULT false,
  secret_id bigint,
  enabled boolean NOT NULL DEFAULT true,
  current_version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, key),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (secret_id, tenant_id) REFERENCES secrets(id, tenant_id),
  CHECK (NOT requires_approval OR side_effect)
);

CREATE TABLE tool_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  tool_id bigint NOT NULL,
  version int NOT NULL CHECK (version > 0),
  input_schema jsonb NOT NULL,
  changelog text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'rejected')),
  created_by text NOT NULL REFERENCES users(id),
  reviewed_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tool_id, version),
  FOREIGN KEY (tool_id, tenant_id) REFERENCES tools(id, tenant_id) ON DELETE CASCADE,
  CHECK (reviewed_by IS NULL OR reviewed_by <> created_by)
);

-- ---------- agents and prompt versions ----------
CREATE TABLE agents (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  provider text NOT NULL DEFAULT 'groq' CHECK (provider IN ('groq', 'mock')),
  max_steps int NOT NULL DEFAULT 6 CHECK (max_steps BETWEEN 1 AND 20),
  max_cost_usd numeric(10,4) NOT NULL DEFAULT 0.02 CHECK (max_cost_usd > 0),
  timeout_s int NOT NULL DEFAULT 60 CHECK (timeout_s BETWEEN 5 AND 300),
  published_version int,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE prompt_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  agent_id bigint NOT NULL,
  version int NOT NULL CHECK (version > 0),
  system_prompt text NOT NULL CHECK (length(system_prompt) BETWEEN 10 AND 8000),
  notes text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'published', 'rejected', 'archived')),
  created_by text NOT NULL REFERENCES users(id),
  reviewed_by text REFERENCES users(id),
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  UNIQUE (agent_id, version),
  FOREIGN KEY (agent_id, tenant_id) REFERENCES agents(id, tenant_id) ON DELETE CASCADE,
  CHECK (reviewed_by IS NULL OR reviewed_by <> created_by)
);
CREATE UNIQUE INDEX one_published_prompt ON prompt_versions (agent_id) WHERE status = 'published';

CREATE TABLE agent_tools (
  tenant_id text NOT NULL,
  agent_id bigint NOT NULL,
  tool_id bigint NOT NULL,
  PRIMARY KEY (agent_id, tool_id),
  FOREIGN KEY (agent_id, tenant_id) REFERENCES agents(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (tool_id, tenant_id) REFERENCES tools(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE releases (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  agent_id bigint NOT NULL,
  tag text NOT NULL CHECK (tag ~ '^v[0-9]+\.[0-9]+\.[0-9]+$'),
  prompt_version int NOT NULL,
  tool_versions jsonb NOT NULL,
  notes text NOT NULL DEFAULT '',
  created_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_id, tag),
  FOREIGN KEY (agent_id, tenant_id) REFERENCES agents(id, tenant_id) ON DELETE CASCADE
);

-- ---------- knowledge ----------
CREATE TABLE knowledge_sources (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE agent_sources (
  tenant_id text NOT NULL,
  agent_id bigint NOT NULL,
  source_id bigint NOT NULL,
  PRIMARY KEY (agent_id, source_id),
  FOREIGN KEY (agent_id, tenant_id) REFERENCES agents(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (source_id, tenant_id) REFERENCES knowledge_sources(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE documents (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  source_id bigint NOT NULL,
  filename text NOT NULL,
  format text NOT NULL CHECK (format IN ('txt', 'md', 'csv', 'json')),
  size_bytes int NOT NULL CHECK (size_bytes > 0),
  content_hash text NOT NULL,
  content text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'indexed', 'failed')),
  error text,
  chunk_count int NOT NULL DEFAULT 0,
  flagged boolean NOT NULL DEFAULT false,
  index_version int NOT NULL DEFAULT 0,
  created_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  indexed_at timestamptz,
  UNIQUE (source_id, content_hash),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (source_id, tenant_id) REFERENCES knowledge_sources(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE chunks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  document_id bigint NOT NULL,
  source_id bigint NOT NULL,
  ord int NOT NULL,
  content text NOT NULL,
  tokens int NOT NULL,
  flagged boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}',
  embedding vector(256) NOT NULL,
  UNIQUE (document_id, ord),
  FOREIGN KEY (document_id, tenant_id) REFERENCES documents(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX chunks_tenant_source ON chunks (tenant_id, source_id);
CREATE INDEX chunks_embedding ON chunks USING hnsw (embedding vector_cosine_ops);

-- ---------- workflows ----------
CREATE TABLE workflows (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE workflow_steps (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  workflow_id bigint NOT NULL,
  ord int NOT NULL CHECK (ord >= 0),
  kind text NOT NULL CHECK (kind IN ('agent', 'approval', 'tool')),
  agent_id bigint,
  tool_id bigint,
  config jsonb NOT NULL DEFAULT '{}',
  UNIQUE (workflow_id, ord),
  FOREIGN KEY (workflow_id, tenant_id) REFERENCES workflows(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id, tenant_id) REFERENCES agents(id, tenant_id),
  FOREIGN KEY (tool_id, tenant_id) REFERENCES tools(id, tenant_id),
  CHECK ((kind = 'agent') = (agent_id IS NOT NULL) AND (kind = 'tool') = (tool_id IS NOT NULL))
);

CREATE TABLE workflow_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  workflow_id bigint NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'awaiting_approval', 'succeeded', 'failed', 'cancelled')),
  current_step int NOT NULL DEFAULT 0,
  input text NOT NULL,
  context jsonb NOT NULL DEFAULT '{"outputs": []}',
  error text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (id, tenant_id),
  FOREIGN KEY (workflow_id, tenant_id) REFERENCES workflows(id, tenant_id) ON DELETE CASCADE
);

-- ---------- runs and traces ----------
CREATE TABLE runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  agent_id bigint NOT NULL,
  workflow_run_id bigint,
  prompt_version int NOT NULL,
  input text NOT NULL CHECK (length(input) BETWEEN 1 AND 4000),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'awaiting_approval', 'succeeded', 'failed', 'cancelled')),
  state jsonb NOT NULL DEFAULT '{"messages": []}',
  step_count int NOT NULL DEFAULT 0 CHECK (step_count >= 0),
  max_steps int NOT NULL,
  cost_usd numeric(12,6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  max_cost_usd numeric(10,4) NOT NULL,
  tokens_in int NOT NULL DEFAULT 0,
  tokens_out int NOT NULL DEFAULT 0,
  deadline_at timestamptz NOT NULL,
  locked_until timestamptz,
  cancel_requested boolean NOT NULL DEFAULT false,
  output text,
  error_code text,
  error text,
  idempotency_key text,
  via text NOT NULL DEFAULT 'ui' CHECK (via IN ('ui', 'api_key', 'workflow')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (id, tenant_id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (agent_id, tenant_id) REFERENCES agents(id, tenant_id),
  FOREIGN KEY (workflow_run_id, tenant_id) REFERENCES workflow_runs(id, tenant_id) ON DELETE CASCADE,
  CHECK ((status IN ('succeeded', 'failed', 'cancelled')) = (finished_at IS NOT NULL))
);
CREATE INDEX runs_tenant_created ON runs (tenant_id, created_at DESC);

CREATE TABLE run_steps (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL,
  run_id bigint NOT NULL,
  ord int NOT NULL,
  kind text NOT NULL CHECK (kind IN ('model', 'tool', 'approval', 'guard', 'final', 'error')),
  name text NOT NULL,
  status text NOT NULL CHECK (status IN ('ok', 'blocked', 'error', 'waiting')),
  input jsonb,
  output jsonb,
  provider text,
  tokens_in int NOT NULL DEFAULT 0,
  tokens_out int NOT NULL DEFAULT 0,
  cost_usd numeric(12,6) NOT NULL DEFAULT 0,
  latency_ms int,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, ord),
  FOREIGN KEY (run_id, tenant_id) REFERENCES runs(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE tool_actions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  run_id bigint,
  workflow_run_id bigint,
  tool_id bigint NOT NULL,
  tool_version int NOT NULL,
  idempotency_key text NOT NULL,
  args jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'pending_approval', 'executed', 'rejected', 'failed')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  executed_at timestamptz,
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (tool_id, tenant_id) REFERENCES tools(id, tenant_id),
  FOREIGN KEY (run_id, tenant_id) REFERENCES runs(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (workflow_run_id, tenant_id) REFERENCES workflow_runs(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE approvals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('tool_action', 'workflow_step')),
  run_id bigint,
  workflow_run_id bigint,
  tool_action_id bigint,
  summary text NOT NULL,
  requested_by text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by text REFERENCES users(id),
  decided_at timestamptz,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (run_id, tenant_id) REFERENCES runs(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (workflow_run_id, tenant_id) REFERENCES workflow_runs(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (tool_action_id, tenant_id) REFERENCES tool_actions(id, tenant_id) ON DELETE CASCADE,
  CHECK ((status = 'pending') = (decided_by IS NULL))
);
CREATE UNIQUE INDEX one_approval_per_action ON approvals (tool_action_id) WHERE tool_action_id IS NOT NULL;

-- sandbox systems the tools act on
CREATE TABLE sandbox_customers (
  tenant_id text NOT NULL REFERENCES tenants(id),
  email text NOT NULL,
  name text NOT NULL,
  plan text NOT NULL,
  open_tickets int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, email)
);
CREATE TABLE sandbox_tickets (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  tool_action_id bigint NOT NULL UNIQUE,
  subject text NOT NULL,
  priority text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sandbox_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  tool_action_id bigint NOT NULL UNIQUE,
  to_address text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- usage, billing, providers ----------
CREATE TABLE usage_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  run_id bigint,
  agent_id bigint,
  provider text NOT NULL,
  model text NOT NULL,
  tokens_in int NOT NULL CHECK (tokens_in >= 0),
  tokens_out int NOT NULL CHECK (tokens_out >= 0),
  cost_usd numeric(12,6) NOT NULL CHECK (cost_usd >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX usage_tenant_time ON usage_events (tenant_id, created_at);

CREATE TABLE invoices (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  period text NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  plan_id text NOT NULL REFERENCES plans(id),
  base_cents int NOT NULL,
  usage_cents int NOT NULL,
  total_cents int NOT NULL CHECK (total_cents = base_cents + usage_cents),
  tokens bigint NOT NULL,
  runs int NOT NULL,
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'paid')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, period)
);

CREATE TABLE provider_health (
  provider text PRIMARY KEY,
  forced_outage boolean NOT NULL DEFAULT false,
  calls int NOT NULL DEFAULT 0,
  failures int NOT NULL DEFAULT 0,
  consecutive_failures int NOT NULL DEFAULT 0,
  last_ok_at timestamptz,
  last_error_at timestamptz,
  last_error text,
  avg_latency_ms int NOT NULL DEFAULT 0
);

-- ---------- security events and audit ----------
CREATE TABLE security_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text REFERENCES tenants(id),
  run_id bigint,
  kind text NOT NULL CHECK (kind IN ('prompt_injection', 'tool_blocked', 'cross_tenant', 'redaction', 'loop_guard', 'quota', 'cost_cap', 'step_cap', 'malformed_output', 'invalid_key')),
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_events_time ON security_events (created_at DESC);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id text,
  actor text,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  before jsonb,
  after jsonb,
  request_id text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_tenant_time ON audit_log (tenant_id, at DESC);
