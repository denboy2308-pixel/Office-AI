-- Migration: 0002_phase2_persistent_workforce (UP)
-- Description: Add persistent workforce execution columns, Kanban-autonomous foreign keys,
--              schema_migrations registry, and query-driven B-tree indexes.
-- Safety: Non-destructive additive DDL only (zero data dropped).

ALTER TABLE "agent_profiles"
  ADD COLUMN IF NOT EXISTS "max_concurrent_tasks" integer NOT NULL DEFAULT 1;

ALTER TABLE "project_tasks"
  ADD COLUMN IF NOT EXISTS "autonomous_task_id" integer REFERENCES "autonomous_tasks"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "assigned_agent_id" integer REFERENCES "agent_profiles"("id") ON DELETE SET NULL;

ALTER TABLE "autonomous_tasks"
  ADD COLUMN IF NOT EXISTS "priority_score" integer NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS "next_retry_at" timestamp,
  ADD COLUMN IF NOT EXISTS "execution_attempt" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lock_token" text,
  ADD COLUMN IF NOT EXISTS "lease_expires_at" timestamp,
  ADD COLUMN IF NOT EXISTS "started_at" timestamp,
  ADD COLUMN IF NOT EXISTS "completed_at" timestamp,
  ADD COLUMN IF NOT EXISTS "total_duration_ms" integer NOT NULL DEFAULT 0;

-- Backfill deterministic priority_score from priority label
UPDATE "autonomous_tasks"
SET "priority_score" = CASE
  WHEN "priority" = 'Kritis' THEN 4
  WHEN "priority" = 'Tinggi' THEN 3
  WHEN "priority" = 'Rendah' THEN 1
  ELSE 2
END;

CREATE TABLE IF NOT EXISTS "schema_migrations" (
  "id" serial PRIMARY KEY,
  "version" text NOT NULL UNIQUE,
  "description" text NOT NULL,
  "checksum" text NOT NULL,
  "rollback_file" text NOT NULL,
  "applied_by" text NOT NULL DEFAULT 'system',
  "applied_at" timestamp NOT NULL DEFAULT now()
);

-- Query-driven B-tree indexes
CREATE INDEX IF NOT EXISTS "idx_memberships_org_user" ON "memberships" ("organization_id", "user_id");
CREATE INDEX IF NOT EXISTS "idx_memberships_org_email" ON "memberships" ("organization_id", "email");
CREATE INDEX IF NOT EXISTS "idx_project_members_project_member" ON "project_members" ("project_id", "member_id");
CREATE INDEX IF NOT EXISTS "idx_project_members_org_member" ON "project_members" ("organization_id", "member_id");
CREATE INDEX IF NOT EXISTS "idx_channel_members_channel_member" ON "channel_members" ("channel_id", "member_id");
CREATE INDEX IF NOT EXISTS "idx_channel_members_org_member" ON "channel_members" ("organization_id", "member_id");
CREATE INDEX IF NOT EXISTS "idx_agent_profiles_org_status" ON "agent_profiles" ("organization_id", "status", "live_state");
CREATE INDEX IF NOT EXISTS "idx_messages_channel_created" ON "messages" ("channel_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_messages_autonomous_task" ON "messages" ("autonomous_task_id");
CREATE INDEX IF NOT EXISTS "idx_activity_events_org_created" ON "activity_events" ("organization_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_audit_events_org_created" ON "audit_events" ("organization_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_project_tasks_org_project" ON "project_tasks" ("organization_id", "project_id", "status");
CREATE INDEX IF NOT EXISTS "idx_project_tasks_autonomous_task" ON "project_tasks" ("autonomous_task_id");
CREATE INDEX IF NOT EXISTS "idx_project_tasks_assigned_agent" ON "project_tasks" ("assigned_agent_id");
CREATE INDEX IF NOT EXISTS "idx_autonomous_commands_org_status" ON "autonomous_commands" ("organization_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "idx_autonomous_commands_project" ON "autonomous_commands" ("project_id");
CREATE INDEX IF NOT EXISTS "idx_autonomous_tasks_queue" ON "autonomous_tasks" ("organization_id", "status", "priority_score", "next_retry_at");
CREATE INDEX IF NOT EXISTS "idx_autonomous_tasks_command_status" ON "autonomous_tasks" ("command_id", "status");
CREATE INDEX IF NOT EXISTS "idx_autonomous_tasks_agent_status" ON "autonomous_tasks" ("assigned_agent_id", "status");
CREATE INDEX IF NOT EXISTS "idx_autonomous_tasks_lease" ON "autonomous_tasks" ("status", "lease_expires_at");
CREATE INDEX IF NOT EXISTS "idx_autonomous_task_transitions_task" ON "autonomous_task_transitions" ("task_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_task_handoffs_command" ON "task_handoffs" ("command_id", "status");
CREATE INDEX IF NOT EXISTS "idx_agent_memories_org_agent_created" ON "agent_memories" ("organization_id", "agent_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_supervision_logs_org_created" ON "supervision_logs" ("organization_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_ai_usage_logs_org_created" ON "ai_usage_logs" ("organization_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_ai_usage_logs_command" ON "ai_usage_logs" ("command_id");
CREATE INDEX IF NOT EXISTS "idx_ai_usage_logs_task" ON "ai_usage_logs" ("task_id");
CREATE INDEX IF NOT EXISTS "idx_ai_usage_logs_agent_created" ON "ai_usage_logs" ("agent_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_knowledge_embeddings_org_scope" ON "knowledge_embeddings" ("organization_id", "access_scope");
CREATE INDEX IF NOT EXISTS "idx_autonomous_agent_runs_task_status" ON "autonomous_agent_runs" ("task_id", "status");
CREATE INDEX IF NOT EXISTS "idx_autonomous_agent_runs_cmd_created" ON "autonomous_agent_runs" ("command_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_autonomous_agent_runs_agent_created" ON "autonomous_agent_runs" ("agent_id", "created_at");
