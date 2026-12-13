-- Migration: 0002_phase2_persistent_workforce (DOWN / ROLLBACK)
-- Description: Cleanly reverses Phase 2A indexes and additive columns without deleting pre-existing production data.
-- Procedure: Run only after confirming backup .backups/phase2-pre-migration.json and switching to pre-Phase-2 git branch.

DROP INDEX IF EXISTS "idx_autonomous_agent_runs_agent_created";
DROP INDEX IF EXISTS "idx_autonomous_agent_runs_cmd_created";
DROP INDEX IF EXISTS "idx_autonomous_agent_runs_task_status";
DROP INDEX IF EXISTS "idx_knowledge_embeddings_org_scope";
DROP INDEX IF EXISTS "idx_ai_usage_logs_agent_created";
DROP INDEX IF EXISTS "idx_ai_usage_logs_task";
DROP INDEX IF EXISTS "idx_ai_usage_logs_command";
DROP INDEX IF EXISTS "idx_ai_usage_logs_org_created";
DROP INDEX IF EXISTS "idx_supervision_logs_org_created";
DROP INDEX IF EXISTS "idx_agent_memories_org_agent_created";
DROP INDEX IF EXISTS "idx_task_handoffs_command";
DROP INDEX IF EXISTS "idx_autonomous_task_transitions_task";
DROP INDEX IF EXISTS "idx_autonomous_tasks_lease";
DROP INDEX IF EXISTS "idx_autonomous_tasks_agent_status";
DROP INDEX IF EXISTS "idx_autonomous_tasks_command_status";
DROP INDEX IF EXISTS "idx_autonomous_tasks_queue";
DROP INDEX IF EXISTS "idx_autonomous_commands_project";
DROP INDEX IF EXISTS "idx_autonomous_commands_org_status";
DROP INDEX IF EXISTS "idx_project_tasks_assigned_agent";
DROP INDEX IF EXISTS "idx_project_tasks_autonomous_task";
DROP INDEX IF EXISTS "idx_project_tasks_org_project";
DROP INDEX IF EXISTS "idx_audit_events_org_created";
DROP INDEX IF EXISTS "idx_activity_events_org_created";
DROP INDEX IF EXISTS "idx_messages_autonomous_task";
DROP INDEX IF EXISTS "idx_messages_channel_created";
DROP INDEX IF EXISTS "idx_agent_profiles_org_status";
DROP INDEX IF EXISTS "idx_channel_members_org_member";
DROP INDEX IF EXISTS "idx_channel_members_channel_member";
DROP INDEX IF EXISTS "idx_project_members_org_member";
DROP INDEX IF EXISTS "idx_project_members_project_member";
DROP INDEX IF EXISTS "idx_memberships_org_email";
DROP INDEX IF EXISTS "idx_memberships_org_user";

ALTER TABLE "autonomous_tasks"
  DROP COLUMN IF EXISTS "total_duration_ms",
  DROP COLUMN IF EXISTS "completed_at",
  DROP COLUMN IF EXISTS "started_at",
  DROP COLUMN IF EXISTS "lease_expires_at",
  DROP COLUMN IF EXISTS "lock_token",
  DROP COLUMN IF EXISTS "execution_attempt",
  DROP COLUMN IF EXISTS "next_retry_at",
  DROP COLUMN IF EXISTS "priority_score";

ALTER TABLE "project_tasks"
  DROP COLUMN IF EXISTS "assigned_agent_id",
  DROP COLUMN IF EXISTS "autonomous_task_id";

ALTER TABLE "agent_profiles"
  DROP COLUMN IF EXISTS "max_concurrent_tasks";

DELETE FROM "schema_migrations" WHERE "version" = '0002_phase2_persistent_workforce';
