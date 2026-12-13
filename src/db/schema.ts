import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const organizations = pgTable('organizations', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  industry: text('industry').notNull().default('Teknologi & Operasional Perusahaan'),
  ownerEmail: text('owner_email').notNull(),
  retentionDays: integer('retention_days').notNull().default(365),
  notifyApprovals: boolean('notify_approvals').notNull().default(true),
  notifyCriticalIssues: boolean('notify_critical_issues').notNull().default(true),
  notifyServiceIncidents: boolean('notify_service_incidents').notNull().default(true),
  notifyKnowledgeReviews: boolean('notify_knowledge_reviews').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull(),
  photoUrl: text('photo_url'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const offices = pgTable('offices', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  city: text('city').notNull(),
  country: text('country').notNull(),
  address: text('address').notNull(),
  isHeadquarters: boolean('is_headquarters').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const jobRoles = pgTable('job_roles', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  name: text('name').notNull(),
  department: text('department').notNull(),
  accentColor: text('accent_color').notNull().default('#14B8A6'),
  defaultSkillsJson: text('default_skills_json').notNull().default('[]'),
  responsibilities: text('responsibilities').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const memberships = pgTable(
  'memberships',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    officeId: integer('office_id')
      .references(() => offices.id)
      .notNull(),
    userId: integer('user_id').references(() => users.id),
    jobRoleId: integer('job_role_id')
      .references(() => jobRoles.id)
      .notNull(),
    fullName: text('full_name').notNull(),
    email: text('email').notNull(),
    isOwner: boolean('is_owner').notNull().default(false),
    skillsJson: text('skills_json').notNull().default('[]'),
    permissionsJson: text('permissions_json').notNull().default('[]'),
    officeZone: text('office_zone').notNull().default('project_zone'),
    deskSlot: integer('desk_slot'),
    assignedAgentId: integer('assigned_agent_id').references((): AnyPgColumn => agentProfiles.id, {
      onDelete: 'set null',
    }),
    currentActivity: text('current_activity').notNull().default('Bekerja di Office Pusat'),
    activeProjectId: integer('active_project_id').references((): AnyPgColumn => projects.id, {
      onDelete: 'set null',
    }),
    avatarStyle: text('avatar_style').notNull().default('teal'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_memberships_org_user').on(t.organizationId, t.userId),
    index('idx_memberships_org_email').on(t.organizationId, t.email),
  ],
);

export const branches = pgTable('branches', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  officeId: integer('office_id')
    .references(() => offices.id)
    .notNull(),
  branchCode: text('branch_code').notNull().unique(),
  name: text('name').notNull(),
  city: text('city').notNull(),
  country: text('country').notNull(),
  picMemberId: integer('pic_member_id').references(() => memberships.id),
  address: text('address'),
  notes: text('notes'),
  status: text('status').notNull().default('Direncanakan'),
  activatedOfficeId: integer('activated_office_id').references(() => offices.id),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const projects = pgTable('projects', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  officeId: integer('office_id')
    .references(() => offices.id)
    .notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  summary: text('summary').notNull(),
  status: text('status').notNull().default('Direncanakan'),
  ownerMemberId: integer('owner_member_id').references(() => memberships.id),
  blockerNote: text('blocker_note'),
  outcomeSummary: text('outcome_summary'),
  departmentScope: text('department_scope').notNull().default('Lintas Divisi'),
  targetDate: text('target_date').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const projectMembers = pgTable(
  'project_members',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    projectId: integer('project_id')
      .references(() => projects.id)
      .notNull(),
    memberId: integer('member_id')
      .references(() => memberships.id)
      .notNull(),
    domainRole: text('domain_role').notNull(),
    authorityScope: text('authority_scope').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_project_members_project_member').on(t.projectId, t.memberId),
    index('idx_project_members_org_member').on(t.organizationId, t.memberId),
  ],
);

export const projectTransitions = pgTable('project_transitions', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  projectId: integer('project_id')
    .references(() => projects.id)
    .notNull(),
  fromStatus: text('from_status').notNull(),
  toStatus: text('to_status').notNull(),
  reason: text('reason').notNull(),
  blockerNote: text('blocker_note'),
  outcomeSummary: text('outcome_summary'),
  actorName: text('actor_name').notNull(),
  actorMemberId: integer('actor_member_id').references(() => memberships.id),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const issues = pgTable('issues', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  projectId: integer('project_id')
    .references(() => projects.id)
    .notNull(),
  code: text('code').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  severity: text('severity').notNull().default('Sedang'),
  status: text('status').notNull().default('Baru'),
  assigneeMemberId: integer('assignee_member_id').references(() => memberships.id),
  reporterMemberId: integer('reporter_member_id').references(() => memberships.id),
  duplicateOfIssueId: integer('duplicate_of_issue_id'),
  resolutionSummary: text('resolution_summary'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const issueTransitions = pgTable('issue_transitions', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  issueId: integer('issue_id')
    .references(() => issues.id)
    .notNull(),
  fromStatus: text('from_status').notNull(),
  toStatus: text('to_status').notNull(),
  reason: text('reason').notNull(),
  actorName: text('actor_name').notNull(),
  actorMemberId: integer('actor_member_id').references(() => memberships.id),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const channels = pgTable('channels', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  officeId: integer('office_id')
    .references(() => offices.id)
    .notNull(),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  channelType: text('channel_type').notNull().default('general'),
  projectId: integer('project_id').references(() => projects.id),
  department: text('department'),
  description: text('description').notNull(),
  isPrivate: boolean('is_private').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const channelMembers = pgTable(
  'channel_members',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    channelId: integer('channel_id')
      .references(() => channels.id)
      .notNull(),
    memberId: integer('member_id')
      .references(() => memberships.id)
      .notNull(),
    canWrite: boolean('can_write').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_channel_members_channel_member').on(t.channelId, t.memberId),
    index('idx_channel_members_org_member').on(t.organizationId, t.memberId),
  ],
);

export const agentProfiles = pgTable(
  'agent_profiles',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    jobRoleId: integer('job_role_id')
      .references(() => jobRoles.id)
      .notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    roleTitle: text('role_title').notNull(),
    department: text('department').notNull().default('Operasional'),
    description: text('description').notNull(),
    status: text('status').notNull().default('Aktif'),
    skillsJson: text('skills_json').notNull().default('[]'),
    toolsJson: text('tools_json').notNull().default('[]'),
    dataPermissionsJson: text('data_permissions_json').notNull().default('[]'),
    actionPermissionsJson: text('action_permissions_json').notNull().default('[]'),
    requiresOwnerApprovalForJson: text('requires_owner_approval_for_json').notNull().default('[]'),
    assignedMemberId: integer('assigned_member_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    officeZone: text('office_zone').notNull().default('ai_station'),
    currentActivity: text('current_activity').notNull().default('Siaga melayani permintaan berizin'),
    systemInstructions: text('system_instructions').notNull().default(''),
    liveState: text('live_state').notNull().default('Idle'),
    isOnline: boolean('is_online').notNull().default(true),
    maxConcurrentTasks: integer('max_concurrent_tasks').notNull().default(1),
    lastHeartbeatAt: timestamp('last_heartbeat_at').defaultNow().notNull(),
    memorySummary: text('memory_summary').notNull().default(''),
    tasksCompletedCount: integer('tasks_completed_count').notNull().default(0),
    tasksFailedCount: integer('tasks_failed_count').notNull().default(0),
    avgLatencyMs: integer('avg_latency_ms').notNull().default(0),
    totalTokensUsed: integer('total_tokens_used').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_agent_profiles_org_status').on(t.organizationId, t.status, t.liveState)],
);

export const messages = pgTable(
  'messages',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    channelId: integer('channel_id')
      .references(() => channels.id)
      .notNull(),
    senderMemberId: integer('sender_member_id').references(() => memberships.id),
    senderAgentId: integer('sender_agent_id').references(() => agentProfiles.id),
    senderName: text('sender_name').notNull(),
    senderRoleLabel: text('sender_role_label').notNull(),
    content: text('content').notNull(),
    replyToMessageId: integer('reply_to_message_id'),
    projectId: integer('project_id').references(() => projects.id),
    autonomousTaskId: integer('autonomous_task_id').references((): AnyPgColumn => autonomousTasks.id, {
      onDelete: 'set null',
    }),
    messageType: text('message_type').notNull().default('chat'),
    isPrivate: boolean('is_private').notNull().default(false),
    isSensitive: boolean('is_sensitive').notNull().default(false),
    citationsJson: text('citations_json').notNull().default('[]'),
    promotedIssueId: integer('promoted_issue_id'),
    promotedKnowledgeId: integer('promoted_knowledge_id'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_messages_channel_created').on(t.channelId, t.createdAt),
    index('idx_messages_autonomous_task').on(t.autonomousTaskId),
  ],
);

export const documents = pgTable('documents', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  officeId: integer('office_id')
    .references(() => offices.id)
    .notNull(),
  projectId: integer('project_id').references(() => projects.id),
  code: text('code').notNull(),
  title: text('title').notNull(),
  category: text('category').notNull(),
  summary: text('summary').notNull(),
  contentText: text('content_text').notNull(),
  ownerMemberId: integer('owner_member_id').references(() => memberships.id),
  accessLevel: text('access_level').notNull().default('office_pusat'),
  allowedDepartmentsJson: text('allowed_departments_json').notNull().default('[]'),
  versionLabel: text('version_label').notNull().default('v1.0'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const agentRuns = pgTable('agent_runs', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  agentId: integer('agent_id')
    .references(() => agentProfiles.id)
    .notNull(),
  callerMemberId: integer('caller_member_id').references(() => memberships.id),
  callerName: text('caller_name').notNull(),
  prompt: text('prompt').notNull(),
  responseText: text('response_text').notNull(),
  sourcesJson: text('sources_json').notNull().default('[]'),
  status: text('status').notNull().default('Selesai'),
  channelId: integer('channel_id').references(() => channels.id),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const agentPackets = pgTable('agent_packets', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  fromAgentId: integer('from_agent_id')
    .references(() => agentProfiles.id)
    .notNull(),
  toAgentId: integer('to_agent_id')
    .references(() => agentProfiles.id)
    .notNull(),
  purpose: text('purpose').notNull(),
  summary: text('summary').notNull(),
  requestDetail: text('request_detail').notNull(),
  sourcesJson: text('sources_json').notNull().default('[]'),
  permissionScope: text('permission_scope').notNull(),
  approvalStatus: text('approval_status').notNull().default('Menunggu'),
  reviewedByName: text('reviewed_by_name'),
  reviewedAt: timestamp('reviewed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const agentApprovals = pgTable('agent_approvals', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  agentId: integer('agent_id')
    .references(() => agentProfiles.id)
    .notNull(),
  agentRunId: integer('agent_run_id').references(() => agentRuns.id),
  packetId: integer('packet_id').references(() => agentPackets.id),
  title: text('title').notNull(),
  actionType: text('action_type').notNull(),
  summary: text('summary').notNull(),
  requestedByName: text('requested_by_name').notNull(),
  status: text('status').notNull().default('Menunggu'),
  decisionNote: text('decision_note'),
  reviewedByName: text('reviewed_by_name'),
  reviewedAt: timestamp('reviewed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const knowledgeRecords = pgTable('knowledge_records', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  code: text('code').notNull(),
  nodeType: text('node_type').notNull(),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  problemText: text('problem_text'),
  causeText: text('cause_text'),
  stepsText: text('steps_text'),
  resultText: text('result_text'),
  preventionText: text('prevention_text'),
  ownerMemberId: integer('owner_member_id').references(() => memberships.id),
  accessScope: text('access_scope').notNull().default('office_pusat'),
  projectId: integer('project_id').references(() => projects.id),
  sourceIssueId: integer('source_issue_id').references(() => issues.id),
  verificationStatus: text('verification_status').notNull().default('draft'),
  versionNumber: integer('version_number').notNull().default(1),
  approvedByName: text('approved_by_name'),
  approvedAt: timestamp('approved_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const knowledgeSources = pgTable('knowledge_sources', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  knowledgeId: integer('knowledge_id')
    .references(() => knowledgeRecords.id)
    .notNull(),
  sourceType: text('source_type').notNull(),
  sourceRefId: integer('source_ref_id'),
  sourceTitle: text('source_title').notNull(),
  sourceDetail: text('source_detail').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const knowledgeVersions = pgTable('knowledge_versions', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  knowledgeId: integer('knowledge_id')
    .references(() => knowledgeRecords.id)
    .notNull(),
  versionNumber: integer('version_number').notNull(),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  correctionReason: text('correction_reason').notNull(),
  editorName: text('editor_name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const knowledgeRelations = pgTable('knowledge_relations', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  fromType: text('from_type').notNull(),
  fromId: integer('from_id').notNull(),
  fromLabel: text('from_label').notNull(),
  relationType: text('relation_type').notNull(),
  toType: text('to_type').notNull(),
  toId: integer('to_id').notNull(),
  toLabel: text('to_label').notNull(),
  sourceTitle: text('source_title').notNull(),
  sourceRef: text('source_ref').notNull(),
  createdByName: text('created_by_name').notNull(),
  verificationStatus: text('verification_status').notNull().default('verified'),
  accessScope: text('access_scope').notNull().default('office_pusat'),
  revokedReason: text('revoked_reason'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const activityEvents = pgTable(
  'activity_events',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    projectId: integer('project_id').references(() => projects.id),
    eventType: text('event_type').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    actorName: text('actor_name').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: integer('source_id'),
    sourceLabel: text('source_label').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_activity_events_org_created').on(t.organizationId, t.createdAt)],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    category: text('category').notNull(),
    action: text('action').notNull(),
    actorName: text('actor_name').notNull(),
    actorRole: text('actor_role').notNull(),
    targetType: text('target_type').notNull(),
    targetLabel: text('target_label').notNull(),
    detail: text('detail').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_audit_events_org_created').on(t.organizationId, t.createdAt)],
);

export const serverComponents = pgTable('server_components', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  name: text('name').notNull(),
  category: text('category').notNull(),
  status: text('status').notNull().default('Normal'),
  availabilityPct: text('availability_pct').notNull().default('99.98%'),
  summaryNote: text('summary_note').notNull(),
  incidentDetail: text('incident_detail'),
  impactAction: text('impact_action'),
  lastCheckedAt: timestamp('last_checked_at').defaultNow().notNull(),
});

export const projectTasks = pgTable(
  'project_tasks',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    officeId: integer('office_id')
      .references(() => offices.id)
      .notNull(),
    projectId: integer('project_id').references(() => projects.id),
    autonomousTaskId: integer('autonomous_task_id').references((): AnyPgColumn => autonomousTasks.id, {
      onDelete: 'set null',
    }),
    assignedAgentId: integer('assigned_agent_id').references(() => agentProfiles.id, {
      onDelete: 'set null',
    }),
    code: text('code').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    department: text('department').notNull().default('Lintas Divisi'),
    assigneeMemberId: integer('assignee_member_id').references(() => memberships.id),
    status: text('status').notNull().default('Baru'),
    priority: text('priority').notNull().default('Sedang'),
    dueDate: text('due_date'),
    sourceMessageId: integer('source_message_id').references(() => messages.id),
    createdByName: text('created_by_name').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_project_tasks_org_project').on(t.organizationId, t.projectId, t.status),
    index('idx_project_tasks_autonomous_task').on(t.autonomousTaskId),
    index('idx_project_tasks_assigned_agent').on(t.assignedAgentId),
  ],
);

export const studioPreferences = pgTable('studio_preferences', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  officeId: integer('office_id')
    .references(() => offices.id)
    .notNull(),
  themePreset: text('theme_preset').notNull().default('Ungu Muda & Abu'),
  wallHex: text('wall_hex').notNull().default('#C8BDD8'),
  floorHex: text('floor_hex').notNull().default('#D2D5DA'),
  backdropHex: text('backdrop_hex').notNull().default('#090B10'),
  brightness: text('brightness').notNull().default('0.82'),
  updatedByName: text('updated_by_name').notNull().default('Owner'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const meetingMinutes = pgTable('meeting_minutes', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  channelId: integer('channel_id')
    .references(() => channels.id)
    .notNull(),
  projectId: integer('project_id').references(() => projects.id),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  decisionsJson: text('decisions_json').notNull().default('[]'),
  actionItemsJson: text('action_items_json').notNull().default('[]'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const dailyBriefs = pgTable('daily_briefs', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull(),
  briefDate: text('brief_date').notNull(),
  headline: text('headline').notNull(),
  summary: text('summary').notNull(),
  highlightsJson: text('highlights_json').notNull().default('[]'),
  risksJson: text('risks_json').notNull().default('[]'),
  nextActionsJson: text('next_actions_json').notNull().default('[]'),
  generatedByName: text('generated_by_name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// ---------------------------------------------------------------------------
// Autonomous Multi-Agent Workforce Tables
// ---------------------------------------------------------------------------

export const autonomousControlState = pgTable('autonomous_control_state', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id)
    .notNull()
    .unique(),
  isPaused: boolean('is_paused').notNull().default(false),
  emergencyStopped: boolean('emergency_stopped').notNull().default(false),
  emergencyReason: text('emergency_reason'),
  maxConcurrentTasks: integer('max_concurrent_tasks').notNull().default(2),
  maxToolCallsPerTask: integer('max_tool_calls_per_task').notNull().default(6),
  maxDailyAiCostUsd: text('max_daily_ai_cost_usd').notNull().default('2.000000'),
  defaultCommandBudgetUsd: text('default_command_budget_usd').notNull().default('0.500000'),
  lastSupervisionAt: timestamp('last_supervision_at'),
  updatedByName: text('updated_by_name').notNull().default('System'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const autonomousCommands = pgTable(
  'autonomous_commands',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    officeId: integer('office_id')
      .references(() => offices.id)
      .notNull(),
    projectId: integer('project_id').references(() => projects.id),
    channelId: integer('channel_id').references(() => channels.id),
    code: text('code').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    commandText: text('command_text').notNull(),
    objective: text('objective').notNull(),
    priority: text('priority').notNull().default('Tinggi'),
    status: text('status').notNull().default('PLANNING'),
    acceptanceCriteriaJson: text('acceptance_criteria_json').notNull().default('[]'),
    planSummary: text('plan_summary').notNull().default(''),
    completionReport: text('completion_report'),
    maxBudgetUsd: text('max_budget_usd').notNull().default('0.500000'),
    spentCostUsd: text('spent_cost_usd').notNull().default('0.000000'),
    maxSteps: integer('max_steps').notNull().default(16),
    currentSteps: integer('current_steps').notNull().default(0),
    createdByMemberId: integer('created_by_member_id').references(() => memberships.id),
    createdByName: text('created_by_name').notNull(),
    startedAt: timestamp('started_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_autonomous_commands_org_status').on(t.organizationId, t.status, t.createdAt),
    index('idx_autonomous_commands_project').on(t.projectId),
  ],
);

export const autonomousTasks = pgTable(
  'autonomous_tasks',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    commandId: integer('command_id')
      .references(() => autonomousCommands.id)
      .notNull(),
    projectId: integer('project_id').references(() => projects.id),
    channelId: integer('channel_id').references(() => channels.id),
    code: text('code').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    instructions: text('instructions').notNull(),
    acceptanceCriteria: text('acceptance_criteria').notNull(),
    expectedOutput: text('expected_output').notNull(),
    assignedAgentId: integer('assigned_agent_id').references(() => agentProfiles.id),
    assignedMemberId: integer('assigned_member_id').references(() => memberships.id),
    dependsOnTaskIdsJson: text('depends_on_task_ids_json').notNull().default('[]'),
    status: text('status').notNull().default('PENDING'),
    priority: text('priority').notNull().default('Sedang'),
    priorityScore: integer('priority_score').notNull().default(2),
    autonomyLevel: integer('autonomy_level').notNull().default(1),
    workPlan: text('work_plan'),
    outputText: text('output_text'),
    outputArtifactsJson: text('output_artifacts_json').notNull().default('[]'),
    checkpointJson: text('checkpoint_json').notNull().default('{}'),
    verificationNotes: text('verification_notes'),
    verifiedByCoordinator: boolean('verified_by_coordinator').notNull().default(false),
    retryCount: integer('retry_count').notNull().default(0),
    maxRetries: integer('max_retries').notNull().default(2),
    nextRetryAt: timestamp('next_retry_at'),
    executionAttempt: integer('execution_attempt').notNull().default(0),
    delegationDepth: integer('delegation_depth').notNull().default(0),
    timeoutMs: integer('timeout_ms').notNull().default(90000),
    deadLetterReason: text('dead_letter_reason'),
    requiresApproval: boolean('requires_approval').notNull().default(false),
    approvalId: integer('approval_id').references(() => agentApprovals.id),
    lockedBy: text('locked_by'),
    lockToken: text('lock_token'),
    lockedAt: timestamp('locked_at'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    totalDurationMs: integer('total_duration_ms').notNull().default(0),
    deadlineAt: timestamp('deadline_at'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_autonomous_tasks_queue').on(t.organizationId, t.status, t.priorityScore, t.nextRetryAt),
    index('idx_autonomous_tasks_command_status').on(t.commandId, t.status),
    index('idx_autonomous_tasks_agent_status').on(t.assignedAgentId, t.status),
    index('idx_autonomous_tasks_lease').on(t.status, t.leaseExpiresAt),
  ],
);

export const autonomousTaskTransitions = pgTable(
  'autonomous_task_transitions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    taskId: integer('task_id')
      .references(() => autonomousTasks.id)
      .notNull(),
    fromStatus: text('from_status').notNull(),
    toStatus: text('to_status').notNull(),
    reason: text('reason').notNull(),
    actorType: text('actor_type').notNull(),
    actorName: text('actor_name').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_autonomous_task_transitions_task').on(t.taskId, t.createdAt)],
);

export const taskHandoffs = pgTable(
  'task_handoffs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    commandId: integer('command_id')
      .references(() => autonomousCommands.id)
      .notNull(),
    projectId: integer('project_id').references(() => projects.id),
    sourceTaskId: integer('source_task_id')
      .references(() => autonomousTasks.id)
      .notNull(),
    targetTaskId: integer('target_task_id').references(() => autonomousTasks.id),
    fromAgentId: integer('from_agent_id')
      .references(() => agentProfiles.id)
      .notNull(),
    toAgentId: integer('to_agent_id')
      .references(() => agentProfiles.id)
      .notNull(),
    objective: text('objective').notNull(),
    instructions: text('instructions').notNull(),
    contextSummary: text('context_summary').notNull(),
    sourceRefsJson: text('source_refs_json').notNull().default('[]'),
    expectedOutput: text('expected_output').notNull(),
    deadlineAt: timestamp('deadline_at'),
    status: text('status').notNull().default('PENDING'),
    responseNote: text('response_note'),
    rejectionReason: text('rejection_reason'),
    chainJson: text('chain_json').notNull().default('[]'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [index('idx_task_handoffs_command').on(t.commandId, t.status)],
);

export const agentMemories = pgTable(
  'agent_memories',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    agentId: integer('agent_id')
      .references(() => agentProfiles.id)
      .notNull(),
    commandId: integer('command_id').references(() => autonomousCommands.id),
    projectId: integer('project_id').references(() => projects.id),
    memoryType: text('memory_type').notNull().default('execution'),
    content: text('content').notNull(),
    sourceRef: text('source_ref').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_agent_memories_org_agent_created').on(t.organizationId, t.agentId, t.createdAt)],
);

export const supervisionLogs = pgTable(
  'supervision_logs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    commandId: integer('command_id').references(() => autonomousCommands.id),
    phase: text('phase').notNull(),
    summary: text('summary').notNull(),
    actionTaken: text('action_taken').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_supervision_logs_org_created').on(t.organizationId, t.createdAt)],
);

export const aiUsageLogs = pgTable(
  'ai_usage_logs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    commandId: integer('command_id').references(() => autonomousCommands.id),
    taskId: integer('task_id').references(() => autonomousTasks.id),
    agentId: integer('agent_id').references(() => agentProfiles.id),
    agentName: text('agent_name').notNull(),
    model: text('model').notNull(),
    operation: text('operation').notNull(),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    estimatedCostUsd: text('estimated_cost_usd').notNull().default('0.000000'),
    latencyMs: integer('latency_ms').notNull().default(0),
    status: text('status').notNull().default('success'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_ai_usage_logs_org_created').on(t.organizationId, t.createdAt),
    index('idx_ai_usage_logs_command').on(t.commandId),
    index('idx_ai_usage_logs_task').on(t.taskId),
    index('idx_ai_usage_logs_agent_created').on(t.agentId, t.createdAt),
  ],
);

export const knowledgeEmbeddings = pgTable(
  'knowledge_embeddings',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    entityType: text('entity_type').notNull(),
    entityId: integer('entity_id').notNull(),
    code: text('code').notNull(),
    title: text('title').notNull(),
    contentText: text('content_text').notNull(),
    accessScope: text('access_scope').notNull().default('office_pusat'),
    verificationStatus: text('verification_status').notNull().default('draft'),
    embeddingJson: text('embedding_json').notNull().default('[]'),
    sourceRef: text('source_ref').notNull(),
    ownerName: text('owner_name').notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [index('idx_knowledge_embeddings_org_scope').on(t.organizationId, t.accessScope)],
);

export const autonomousAgentRuns = pgTable(
  'autonomous_agent_runs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    commandId: integer('command_id')
      .references(() => autonomousCommands.id)
      .notNull(),
    taskId: integer('task_id')
      .references(() => autonomousTasks.id)
      .notNull(),
    projectId: integer('project_id').references(() => projects.id),
    agentId: integer('agent_id')
      .references(() => agentProfiles.id)
      .notNull(),
    agentName: text('agent_name').notNull(),
    model: text('model').notNull(),
    inputSummary: text('input_summary').notNull(),
    toolCallsJson: text('tool_calls_json').notNull().default('[]'),
    outputSummary: text('output_summary').notNull().default(''),
    sourcesJson: text('sources_json').notNull().default('[]'),
    status: text('status').notNull().default('RUNNING'),
    errorText: text('error_text'),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    estimatedCostUsd: text('estimated_cost_usd').notNull().default('0.000000'),
    durationMs: integer('duration_ms').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
  },
  (t) => [
    index('idx_autonomous_agent_runs_task_status').on(t.taskId, t.status),
    index('idx_autonomous_agent_runs_cmd_created').on(t.commandId, t.createdAt),
    index('idx_autonomous_agent_runs_agent_created').on(t.agentId, t.createdAt),
  ],
);

export const schemaMigrations = pgTable('schema_migrations', {
  id: serial('id').primaryKey(),
  version: text('version').notNull().unique(),
  description: text('description').notNull(),
  checksum: text('checksum').notNull(),
  rollbackFile: text('rollback_file').notNull(),
  appliedBy: text('applied_by').notNull().default('system'),
  appliedAt: timestamp('applied_at').defaultNow().notNull(),
});

// ---------------------------------------------------------------------------
// Phase 3A — Real Autonomous AI Tool Execution Tables
// ---------------------------------------------------------------------------

export const agentToolPolicies = pgTable(
  'agent_tool_policies',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    agentId: integer('agent_id')
      .references(() => agentProfiles.id)
      .notNull(),
    toolName: text('tool_name').notNull(),
    isAllowed: boolean('is_allowed').notNull().default(true),
    maxCallsOverride: integer('max_calls_override'),
    updatedByName: text('updated_by_name').notNull().default('Owner'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('idx_agent_tool_policies_unique').on(t.organizationId, t.agentId, t.toolName),
    index('idx_agent_tool_policies_org_agent').on(t.organizationId, t.agentId),
  ],
);

export const toolExecutions = pgTable(
  'tool_executions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    commandId: integer('command_id').references(() => autonomousCommands.id),
    taskId: integer('task_id').references(() => autonomousTasks.id),
    runId: integer('run_id').references(() => autonomousAgentRuns.id),
    projectId: integer('project_id').references(() => projects.id),
    agentId: integer('agent_id')
      .references(() => agentProfiles.id)
      .notNull(),
    agentCode: text('agent_code').notNull(),
    agentName: text('agent_name').notNull(),
    toolName: text('tool_name').notNull(),
    category: text('category').notNull(), // READ | INTERNAL_WRITE | SENSITIVE_ACTION
    permissionLevel: integer('permission_level').notNull().default(1), // 1 | 2 | 3
    purpose: text('purpose').notNull().default(''),
    inputJson: text('input_json').notNull().default('{}'),
    outputJson: text('output_json').notNull().default('{}'),
    status: text('status').notNull().default('RUNNING'), // RUNNING | SUCCESS | FAILED | DENIED | TIMEOUT | PENDING_APPROVAL | APPROVED_EXECUTED | REJECTED
    errorText: text('error_text'),
    retryAttempt: integer('retry_attempt').notNull().default(0),
    durationMs: integer('duration_ms').notNull().default(0),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    estimatedCostUsd: text('estimated_cost_usd').notNull().default('0.000000'),
    requiresApproval: boolean('requires_approval').notNull().default(false),
    approvalId: integer('approval_id').references(() => agentApprovals.id),
    verifiedArtifactRef: text('verified_artifact_ref'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
  },
  (t) => [
    index('idx_tool_executions_org_created').on(t.organizationId, t.createdAt),
    index('idx_tool_executions_task').on(t.taskId, t.createdAt),
    index('idx_tool_executions_agent').on(t.agentId, t.createdAt),
    index('idx_tool_executions_approval').on(t.approvalId),
    index('idx_tool_executions_status').on(t.organizationId, t.status),
  ],
);




