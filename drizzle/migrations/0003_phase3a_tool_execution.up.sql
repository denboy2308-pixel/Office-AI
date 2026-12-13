-- Phase 3A: Real Autonomous AI Tool Execution (UP Migration)
-- Adds Owner tool/cost guardrails on autonomous_control_state, per-agent tool access policies,
-- and complete real tool execution audit & monitoring trail.

BEGIN;

ALTER TABLE autonomous_control_state
  ADD COLUMN IF NOT EXISTS max_tool_calls_per_task integer NOT NULL DEFAULT 6,
  ADD COLUMN IF NOT EXISTS max_daily_ai_cost_usd text NOT NULL DEFAULT '2.000000',
  ADD COLUMN IF NOT EXISTS default_command_budget_usd text NOT NULL DEFAULT '0.500000';

CREATE TABLE IF NOT EXISTS agent_tool_policies (
  id serial PRIMARY KEY,
  organization_id integer NOT NULL REFERENCES organizations(id),
  agent_id integer NOT NULL REFERENCES agent_profiles(id),
  tool_name text NOT NULL,
  is_allowed boolean NOT NULL DEFAULT true,
  max_calls_override integer,
  updated_by_name text NOT NULL DEFAULT 'Owner',
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_tool_policies_unique
  ON agent_tool_policies (organization_id, agent_id, tool_name);

CREATE INDEX IF NOT EXISTS idx_agent_tool_policies_org_agent
  ON agent_tool_policies (organization_id, agent_id);

CREATE TABLE IF NOT EXISTS tool_executions (
  id serial PRIMARY KEY,
  organization_id integer NOT NULL REFERENCES organizations(id),
  command_id integer REFERENCES autonomous_commands(id),
  task_id integer REFERENCES autonomous_tasks(id),
  run_id integer REFERENCES autonomous_agent_runs(id),
  project_id integer REFERENCES projects(id),
  agent_id integer NOT NULL REFERENCES agent_profiles(id),
  agent_code text NOT NULL,
  agent_name text NOT NULL,
  tool_name text NOT NULL,
  category text NOT NULL,
  permission_level integer NOT NULL DEFAULT 1,
  purpose text NOT NULL DEFAULT '',
  input_json text NOT NULL DEFAULT '{}',
  output_json text NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'RUNNING',
  error_text text,
  retry_attempt integer NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL DEFAULT 0,
  prompt_tokens integer NOT NULL DEFAULT 0,
  completion_tokens integer NOT NULL DEFAULT 0,
  total_tokens integer NOT NULL DEFAULT 0,
  estimated_cost_usd text NOT NULL DEFAULT '0.000000',
  requires_approval boolean NOT NULL DEFAULT false,
  approval_id integer REFERENCES agent_approvals(id),
  verified_artifact_ref text,
  created_at timestamp NOT NULL DEFAULT now(),
  completed_at timestamp
);

CREATE INDEX IF NOT EXISTS idx_tool_executions_org_created
  ON tool_executions (organization_id, created_at);

CREATE INDEX IF NOT EXISTS idx_tool_executions_task
  ON tool_executions (task_id, created_at);

CREATE INDEX IF NOT EXISTS idx_tool_executions_agent
  ON tool_executions (agent_id, created_at);

CREATE INDEX IF NOT EXISTS idx_tool_executions_approval
  ON tool_executions (approval_id);

CREATE INDEX IF NOT EXISTS idx_tool_executions_status
  ON tool_executions (organization_id, status);

INSERT INTO schema_migrations (version, description, checksum, rollback_file, applied_by)
VALUES (
  '0003_phase3a_tool_execution',
  'Phase 3A: Real Autonomous AI Tool Registry, per-agent tool policies, tool execution monitoring, and Owner tool/cost guardrails',
  'phase3a-v1-2026-12-13',
  'drizzle/migrations/0003_phase3a_tool_execution.down.sql',
  'system'
)
ON CONFLICT (version) DO NOTHING;

COMMIT;
