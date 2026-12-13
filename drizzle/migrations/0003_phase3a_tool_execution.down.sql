-- Phase 3A: Real Autonomous AI Tool Execution (DOWN Rollback Migration)
-- Reverts Phase 3A tables, indexes, and autonomous_control_state columns without touching Phase 1/2 data.

BEGIN;

DROP INDEX IF EXISTS idx_tool_executions_status;
DROP INDEX IF EXISTS idx_tool_executions_approval;
DROP INDEX IF EXISTS idx_tool_executions_agent;
DROP INDEX IF EXISTS idx_tool_executions_task;
DROP INDEX IF EXISTS idx_tool_executions_org_created;
DROP TABLE IF EXISTS tool_executions;

DROP INDEX IF EXISTS idx_agent_tool_policies_org_agent;
DROP INDEX IF EXISTS idx_agent_tool_policies_unique;
DROP TABLE IF EXISTS agent_tool_policies;

ALTER TABLE autonomous_control_state
  DROP COLUMN IF EXISTS default_command_budget_usd,
  DROP COLUMN IF EXISTS max_daily_ai_cost_usd,
  DROP COLUMN IF EXISTS max_tool_calls_per_task;

DELETE FROM schema_migrations WHERE version = '0003_phase3a_tool_execution';

COMMIT;
