export type NavRoute =
  | 'dashboard'
  | 'command-center'
  | 'neural-network'
  | 'office-pusat'
  | 'chat-grup'
  | 'tambah-cabang'
  | 'aktivitas'
  | 'server-pusat'
  | 'pengaturan';

export type ProjectStatus =
  | 'Draft'
  | 'Direncanakan'
  | 'Berjalan'
  | 'Terhambat'
  | 'Ditinjau'
  | 'Selesai'
  | 'Dibatalkan'
  | 'Diarsipkan';

export const ACTIVE_PROJECT_STATUSES: ProjectStatus[] = ['Berjalan', 'Terhambat', 'Ditinjau'];

export const ALL_PROJECT_STATUSES: ProjectStatus[] = [
  'Draft',
  'Direncanakan',
  'Berjalan',
  'Terhambat',
  'Ditinjau',
  'Selesai',
  'Dibatalkan',
  'Diarsipkan',
];

export type IssueStatus =
  | 'Baru'
  | 'Sedang ditangani'
  | 'Menunggu'
  | 'Terselesaikan'
  | 'Ditutup'
  | 'Duplikat';

export const OPEN_ISSUE_STATUSES: IssueStatus[] = [
  'Baru',
  'Sedang ditangani',
  'Menunggu',
  'Terselesaikan',
];

export const ALL_ISSUE_STATUSES: IssueStatus[] = [
  'Baru',
  'Sedang ditangani',
  'Menunggu',
  'Terselesaikan',
  'Ditutup',
  'Duplikat',
];

export type PermissionKey =
  | 'dashboard:read'
  | 'neural:read'
  | 'neural:review'
  | 'office:read'
  | 'projects:read'
  | 'projects:write'
  | 'issues:read'
  | 'issues:write'
  | 'documents:read'
  | 'documents:write'
  | 'chat:read'
  | 'chat:write'
  | 'agents:invoke_hr'
  | 'agents:invoke_project'
  | 'agents:invoke_admin'
  | 'agents:approve'
  | 'branches:create'
  | 'activity:read'
  | 'audit:read'
  | 'server:read'
  | 'settings:manage';

export const ALL_PERMISSION_KEYS: { key: PermissionKey; label: string; group: string }[] = [
  { key: 'dashboard:read', label: 'Lihat Dashboard Owner', group: 'Kendali' },
  { key: 'neural:read', label: 'Akses Neural Network', group: 'Pengetahuan' },
  { key: 'neural:review', label: 'Sahkan & Koreksi Pengetahuan', group: 'Pengetahuan' },
  { key: 'office:read', label: 'Akses Office Pusat & Live Office', group: 'Operasional' },
  { key: 'projects:read', label: 'Lihat Proyek', group: 'Proyek & Isu' },
  { key: 'projects:write', label: 'Buat & Ubah Status Proyek', group: 'Proyek & Isu' },
  { key: 'issues:read', label: 'Lihat Isu Proyek', group: 'Proyek & Isu' },
  { key: 'issues:write', label: 'Buat & Tangani Isu', group: 'Proyek & Isu' },
  { key: 'documents:read', label: 'Baca Dokumen Berizin', group: 'Dokumen' },
  { key: 'documents:write', label: 'Unggah & Perbarui Dokumen', group: 'Dokumen' },
  { key: 'chat:read', label: 'Baca Chat Grup Berizin', group: 'Komunikasi' },
  { key: 'chat:write', label: 'Kirim Pesan Chat Grup', group: 'Komunikasi' },
  { key: 'agents:invoke_hr', label: 'Panggil Agen HR', group: 'Agen AI' },
  { key: 'agents:invoke_project', label: 'Panggil Agen Proyek', group: 'Agen AI' },
  { key: 'agents:invoke_admin', label: 'Panggil Agen Admin', group: 'Agen AI' },
  { key: 'agents:approve', label: 'Setujui Tindakan & Paket Agen', group: 'Agen AI' },
  { key: 'branches:create', label: 'Catat Cabang Baru', group: 'Organisasi' },
  { key: 'activity:read', label: 'Lihat Kronologi Aktivitas', group: 'Audit' },
  { key: 'audit:read', label: 'Lihat Jejak Audit Sensitif', group: 'Audit' },
  { key: 'server:read', label: 'Pantau Status Server Pusat', group: 'Layanan' },
  { key: 'settings:manage', label: 'Kelola Pengaturan & Izin', group: 'Kendali' },
];

export interface CitationItem {
  sourceType: 'document' | 'project' | 'issue' | 'knowledge' | 'channel';
  sourceId?: number;
  title: string;
  code?: string;
}

export interface SessionProfile {
  organization: {
    id: number;
    name: string;
    industry: string;
    ownerEmail: string;
    retentionDays: number;
    notifyApprovals: boolean;
    notifyCriticalIssues: boolean;
    notifyServiceIncidents: boolean;
    notifyKnowledgeReviews: boolean;
  };
  office: {
    id: number;
    code: string;
    name: string;
    city: string;
    country: string;
    address: string;
  };
  actualUser: {
    id: number;
    uid: string;
    email: string;
    displayName: string;
    photoUrl: string | null;
    isOwner: boolean;
    memberId: number;
  };
  effectiveMember: {
    id: number;
    fullName: string;
    email: string;
    isOwner: boolean;
    jobRoleName: string;
    department: string;
    accentColor: string;
    skills: string[];
    permissions: PermissionKey[];
    officeZone: string;
    currentActivity: string;
  };
  isPreviewing: boolean;
  previewableMembers: Array<{
    id: number;
    fullName: string;
    jobRoleName: string;
    department: string;
    isOwner: boolean;
    accentColor: string;
  }>;
  allowedRoutes: NavRoute[];
}

export interface DashboardPayload {
  period: string;
  fromDate: string;
  toDate: string;
  lastUpdatedAt: string;
  metrics: {
    activeProjects: number;
    plannedProjects: number;
    openIssues: number;
    duplicateIssuesExcluded: number;
    ownerReviews: number;
    pendingApprovals: number;
    pendingKnowledgeDrafts: number;
    pendingAiRelations: number;
    newLearnings: number;
    companyActivities: number;
  };
  attentionItems: Array<{
    id: string;
    kind: 'approval' | 'critical_issue' | 'learning_draft' | 'ai_relation';
    title: string;
    subtitle: string;
    severity: 'info' | 'warning' | 'critical';
    targetRoute: NavRoute;
    targetId?: number;
    createdAt: string;
  }>;
  runningProjects: Array<{
    id: number;
    code: string;
    name: string;
    status: ProjectStatus;
    ownerName: string;
    departmentScope: string;
    blockerNote: string | null;
    openIssueCount: number;
    targetDate: string;
  }>;
  recentActivities: Array<{
    id: number;
    eventType: string;
    title: string;
    summary: string;
    actorName: string;
    sourceType: string;
    sourceId: number | null;
    sourceLabel: string;
    createdAt: string;
  }>;
  serverSummary: {
    overallStatus: 'Normal' | 'Terdegradasi' | 'Gangguan';
    degradedCount: number;
    downCount: number;
    lastCheckedAt: string;
    components: Array<{
      id: number;
      name: string;
      category: string;
      status: string;
      availabilityPct: string;
      summaryNote: string;
      incidentDetail: string | null;
      impactAction: string | null;
      lastCheckedAt: string;
    }>;
  };
  notifications: Array<{
    id: string;
    category: 'Persetujuan' | 'Isu Penting' | 'Gangguan Layanan' | 'Tinjauan';
    title: string;
    detail: string;
    route: NavRoute;
    createdAt: string;
  }>;
  workforceSummary?: {
    activeAgents: Array<{
      id: number;
      name: string;
      roleTitle: string;
      department: string;
      liveState: string;
      currentActivity: string;
      activeTasksCount: number;
      maxConcurrentTasks: number;
    }>;
    activeTasksCount: number;
    waitingTasksCount: number;
    failedOrBlockedCount: number;
    overdueTasksCount: number;
    completedTasksCount: number;
    inFlightCount: number;
    maxConcurrentTasks: number;
    isPaused: boolean;
    emergencyStopped: boolean;
    totalDurationMs: number;
    totalAiCalls: number;
    totalAiTokens: number;
    totalEstimatedCostUsd: number;
  };
}

export interface NeuralGraphNode {
  id: string;
  entityType: 'owner' | 'member' | 'agent' | 'knowledge';
  entityId: number;
  subType: string;
  label: string;
  code?: string;
  summary: string;
  ownerName: string;
  accessScope: string;
  verificationStatus: string;
  versionNumber?: number;
  updatedAt: string;
  accentColor: string;
  skills?: string[];
  details?: {
    problemText?: string | null;
    causeText?: string | null;
    stepsText?: string | null;
    resultText?: string | null;
    preventionText?: string | null;
    approvedByName?: string | null;
    approvedAt?: string | null;
  };
  sources: Array<{
    id: number;
    sourceType: string;
    sourceTitle: string;
    sourceDetail: string;
  }>;
  versions: Array<{
    id: number;
    versionNumber: number;
    title: string;
    summary: string;
    correctionReason: string;
    editorName: string;
    createdAt: string;
  }>;
}

export interface NeuralGraphEdge {
  id: number;
  fromNodeId: string;
  toNodeId: string;
  fromLabel: string;
  toLabel: string;
  relationType: string;
  sourceTitle: string;
  sourceRef: string;
  createdByName: string;
  verificationStatus: 'verified' | 'ai_proposed' | 'revoked';
  accessScope: string;
  revokedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NeuralGraphPayload {
  nodes: NeuralGraphNode[];
  edges: NeuralGraphEdge[];
  flowEvents: Array<{
    id: string;
    stage: 'Peristiwa' | 'Isu' | 'Keputusan' | 'Draf Pembelajaran' | 'Pengetahuan Resmi';
    title: string;
    summary: string;
    actorName: string;
    sourceLabel: string;
    verificationStatus: string;
    nodeId?: string;
    createdAt: string;
  }>;
  lastUpdatedAt: string;
}

export type LiveAgentState =
  | 'Idle'
  | 'Planning'
  | 'Working'
  | 'Researching'
  | 'Communicating'
  | 'Reviewing'
  | 'Blocked'
  | 'Waiting Approval'
  | 'Completed';

export interface LiveOfficeActor {
  id: string;
  kind: 'human' | 'agent';
  entityId: number;
  name: string;
  roleName: string;
  department: string;
  accentColor: string;
  isOwner?: boolean;
  skills: string[];
  permissions?: string[];
  actionPermissions?: string[];
  officeZone: string;
  deskSlot?: number | null;
  avatarStyle?: string;
  assignedAgentId?: number | null;
  assignedAgentName?: string | null;
  assignedMemberId?: number | null;
  assignedMemberName?: string | null;
  currentActivity: string;
  liveState?: LiveAgentState;
  activeTaskCode?: string | null;
  activeProjectId: number | null;
  activeProjectName: string | null;
  channelId: number | null;
  statusLabel: string;
}

export type TaskStatus = 'Baru' | 'Dikerjakan' | 'Ditinjau' | 'Selesai';
export const ALL_TASK_STATUSES: TaskStatus[] = ['Baru', 'Dikerjakan', 'Ditinjau', 'Selesai'];

export interface ProjectTaskItem {
  id: number;
  officeId: number;
  projectId: number | null;
  projectCode: string | null;
  projectName: string | null;
  code: string;
  title: string;
  description: string;
  department: string;
  assigneeMemberId: number | null;
  assigneeName: string;
  autonomousTaskId?: number | null;
  assignedAgentId?: number | null;
  assignedAgentName?: string | null;
  status: TaskStatus;
  priority: 'Rendah' | 'Sedang' | 'Tinggi';
  dueDate: string | null;
  sourceMessageId: number | null;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface StudioPreferences {
  officeId: number;
  themePreset: string;
  wallHex: string;
  floorHex: string;
  backdropHex: string;
  brightness: number;
  updatedByName?: string;
  updatedAt?: string;
}

export interface WhiteboardStats {
  officeName: string;
  runningCount: number;
  blockedCount: number;
  doneCount: number;
  openIssuesCount: number;
  pendingApprovalsCount: number;
  openTasksCount: number;
  topProjects: Array<{ code: string; name: string; status: string }>;
}

export interface OfficeBuildingOption {
  id: number;
  code: string;
  name: string;
  city: string;
  country: string;
  isHeadquarters: boolean;
  memberCount: number;
  projectCount: number;
}

export interface DailyBriefItem {
  id: number;
  briefDate: string;
  headline: string;
  summary: string;
  highlights: string[];
  risks: string[];
  nextActions: string[];
  generatedByName: string;
  createdAt: string;
}

export interface MeetingMinuteItem {
  id: number;
  channelId: number;
  projectId: number | null;
  title: string;
  summary: string;
  decisions: string[];
  actionItems: Array<{ task: string; owner: string; priority: string }>;
  createdByName: string;
  createdAt: string;
}

export interface NeuralQaResult {
  answer: string;
  confidenceNote: string;
  citations: Array<{
    nodeId?: string;
    sourceType: string;
    code: string;
    title: string;
  }>;
}

export type AutonomousCommandStatus =
  | 'PLANNING'
  | 'RUNNING'
  | 'PAUSED'
  | 'NEEDS_APPROVAL'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type AutonomousTaskStatus =
  | 'PENDING'
  | 'ASSIGNED'
  | 'ACCEPTED'
  | 'IN_PROGRESS'
  | 'REVIEW'
  | 'COMPLETED'
  | 'BLOCKED'
  | 'FAILED'
  | 'CANCELLED'
  | 'NEEDS_APPROVAL';

export type HandoffStatus = 'PENDING' | 'ACCEPTED' | 'IN_PROGRESS' | 'COMPLETED' | 'REJECTED';

export type SupervisionPhase = 'MONITOR' | 'ANALYZE' | 'DECIDE' | 'DELEGATE' | 'VERIFY' | 'REPORT';

export interface AutonomousTaskTransitionItem {
  id: number;
  taskId: number;
  fromStatus: string;
  toStatus: string;
  reason: string;
  actorType: string;
  actorName: string;
  createdAt: string;
}

export interface AutonomousTaskItem {
  id: number;
  commandId: number;
  projectId: number | null;
  channelId: number | null;
  code: string;
  title: string;
  description: string;
  instructions: string;
  acceptanceCriteria: string;
  expectedOutput: string;
  assignedAgentId: number | null;
  assignedAgentName: string;
  assignedAgentRole: string;
  assignedAgentDepartment: string;
  assignedMemberId: number | null;
  dependsOnTaskIds: number[];
  status: AutonomousTaskStatus;
  priority: string;
  priorityScore: number;
  autonomyLevel: 1 | 2 | 3;
  workPlan: string | null;
  outputText: string | null;
  outputArtifacts: Array<{ title: string; type: string; documentId?: number; summary: string }>;
  checkpointStage: string | null;
  verificationNotes: string | null;
  verifiedByCoordinator: boolean;
  retryCount: number;
  maxRetries: number;
  nextRetryAt: string | null;
  executionAttempt: number;
  leaseExpiresAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  totalDurationMs: number;
  isOverdue: boolean;
  delegationDepth: number;
  timeoutMs: number;
  deadLetterReason: string | null;
  requiresApproval: boolean;
  approvalId: number | null;
  deadlineAt: string | null;
  lastError: string | null;
  transitions: AutonomousTaskTransitionItem[];
  createdAt: string;
  updatedAt: string;
}

export interface AutonomousAgentRunItem {
  id: number;
  commandId: number;
  taskId: number;
  taskCode: string;
  projectId: number | null;
  agentId: number;
  agentName: string;
  model: string;
  inputSummary: string;
  toolCalls: string[];
  outputSummary: string;
  sources: string[];
  status: string;
  errorText: string | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: string;
  durationMs: number;
  createdAt: string;
  completedAt: string | null;
}

export interface AutonomousCommandItem {
  id: number;
  code: string;
  projectId: number | null;
  projectCode: string | null;
  projectName: string | null;
  channelId: number | null;
  channelName: string | null;
  commandText: string;
  objective: string;
  priority: 'Rendah' | 'Sedang' | 'Tinggi' | 'Kritis';
  status: AutonomousCommandStatus;
  acceptanceCriteria: string[];
  planSummary: string;
  completionReport: string | null;
  maxBudgetUsd: number;
  spentCostUsd: number;
  maxSteps: number;
  currentSteps: number;
  createdByName: string;
  progressPct: number;
  totalTasks: number;
  completedTasks: number;
  blockedTasks: number;
  needsApprovalTasks: number;
  tasks: AutonomousTaskItem[];
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutonomousHandoffItem {
  id: number;
  commandId: number;
  projectId: number | null;
  sourceTaskId: number;
  sourceTaskCode: string;
  targetTaskId: number | null;
  targetTaskCode: string | null;
  fromAgentId: number;
  fromAgentName: string;
  toAgentId: number;
  toAgentName: string;
  objective: string;
  instructions: string;
  contextSummary: string;
  sourceRefs: string[];
  expectedOutput: string;
  deadlineAt: string | null;
  status: HandoffStatus;
  responseNote: string | null;
  rejectionReason: string | null;
  chain: number[];
  createdAt: string;
  updatedAt: string;
}

export interface AutonomousAgentMonitorItem {
  id: number;
  code: string;
  name: string;
  roleTitle: string;
  department: string;
  description: string;
  status: string;
  isOnline: boolean;
  lastHeartbeatAt: string;
  skills: string[];
  tools: string[];
  dataPermissions: string[];
  actionPermissions: string[];
  requiresOwnerApprovalFor: string[];
  currentActivity: string;
  liveState: LiveAgentState;
  systemInstructions: string;
  memorySummary: string;
  activeTasksCount: number;
  maxConcurrentTasks: number;
  utilizationPct: number;
  availabilityStatus: 'available' | 'busy' | 'at_capacity' | 'offline';
  tasksCompletedCount: number;
  tasksFailedCount: number;
  avgLatencyMs: number;
  totalTokensUsed: number;
  recentMemories: Array<{ id: number; memoryType: string; content: string; sourceRef: string; createdAt: string }>;
}

export type ToolPermissionLevel = 1 | 2 | 3;
export type ToolCategory = 'READ' | 'INTERNAL_WRITE' | 'SENSITIVE_ACTION';
export type ToolExecutionStatus =
  | 'RUNNING'
  | 'SUCCESS'
  | 'FAILED'
  | 'DENIED'
  | 'TIMEOUT'
  | 'PENDING_APPROVAL'
  | 'APPROVED_EXECUTED'
  | 'REJECTED';

export interface ToolRegistryItem {
  name: string;
  displayName: string;
  description: string;
  category: ToolCategory;
  permissionLevel: ToolPermissionLevel;
  allowedDepartments: string[];
  allowedRoleKeys: string[];
  defaultMaxCallsPerTask: number;
  timeoutMs: number;
  retryable: boolean;
}

export interface AgentToolPolicyItem {
  id: number;
  agentId: number;
  toolName: string;
  isAllowed: boolean;
  maxCallsOverride: number | null;
  updatedByName: string;
  updatedAt: string;
}

export interface ToolExecutionItem {
  id: number;
  commandId: number | null;
  taskId: number | null;
  runId: number | null;
  projectId: number | null;
  agentId: number;
  agentCode: string;
  agentName: string;
  toolName: string;
  category: ToolCategory;
  permissionLevel: ToolPermissionLevel;
  purpose: string;
  inputJson: string;
  outputJson: string;
  status: ToolExecutionStatus;
  errorText: string | null;
  retryAttempt: number;
  durationMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: string;
  requiresApproval: boolean;
  approvalId: number | null;
  verifiedArtifactRef: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ToolMonitoringSummary {
  totalCalls: number;
  successCalls: number;
  failedCalls: number;
  deniedCalls: number;
  timeoutCalls: number;
  pendingApprovalCalls: number;
  todayAiCostUsd: number;
  registry: ToolRegistryItem[];
  agentPolicies: AgentToolPolicyItem[];
  agentEffectiveTools: Record<number, string[]>;
  recentExecutions: ToolExecutionItem[];
}

export interface AutonomousOverviewPayload {
  controlState: {
    isPaused: boolean;
    emergencyStopped: boolean;
    emergencyReason: string | null;
    maxConcurrentTasks: number;
    maxToolCallsPerTask: number;
    maxDailyAiCostUsd: number;
    defaultCommandBudgetUsd: number;
    lastSupervisionAt: string | null;
    updatedByName: string;
    workerActive: boolean;
    workerId: string;
    inFlightCount: number;
    inFlightTaskIds: number[];
  };
  workforceSummary: {
    activeTasksCount: number;
    waitingTasksCount: number;
    failedTasksCount: number;
    blockedTasksCount: number;
    overdueTasksCount: number;
    completedTasksCount: number;
    activeAgentsCount: number;
    totalDurationMs: number;
  };
  commands: AutonomousCommandItem[];
  handoffs: AutonomousHandoffItem[];
  agentRuns: AutonomousAgentRunItem[];
  agents: AutonomousAgentMonitorItem[];
  employees: Array<{
    id: number;
    fullName: string;
    jobRoleName: string;
    department: string;
    officeZone: string;
    currentActivity: string;
    isOnline: boolean;
    activeProjectName: string | null;
  }>;
  pendingApprovals: Array<{
    id: number;
    agentId: number;
    agentName: string;
    title: string;
    actionType: string;
    summary: string;
    requestedByName: string;
    status: string;
    linkedTaskId: number | null;
    linkedTaskCode: string | null;
    createdAt: string;
  }>;
  blockedTasks: AutonomousTaskItem[];
  supervisionLogs: Array<{
    id: number;
    commandId: number | null;
    phase: SupervisionPhase;
    summary: string;
    actionTaken: string;
    createdAt: string;
  }>;
  recentMessages: Array<{
    id: number;
    channelId: number;
    channelName: string;
    senderName: string;
    senderRoleLabel: string;
    senderAgentId: number | null;
    messageType: string;
    content: string;
    createdAt: string;
  }>;
  neuralActivity: Array<{
    id: number;
    entityType: string;
    code: string;
    title: string;
    accessScope: string;
    verificationStatus: string;
    sourceRef: string;
    ownerName: string;
    updatedAt: string;
  }>;
  aiUsage: {
    totalCalls: number;
    totalPromptTokens: number;
    totalCompletionTokens: number;
    totalTokens: number;
    totalEstimatedCostUsd: number;
    byAgent: Array<{
      agentName: string;
      calls: number;
      totalTokens: number;
      estimatedCostUsd: number;
      avgLatencyMs: number;
    }>;
    recentLogs: Array<{
      id: number;
      agentName: string;
      model: string;
      operation: string;
      totalTokens: number;
      estimatedCostUsd: string;
      latencyMs: number;
      status: string;
      createdAt: string;
    }>;
  };
  toolMonitoring: ToolMonitoringSummary;
}

export interface SemanticSearchResultItem {
  id: number;
  entityType: string;
  entityId: number;
  code: string;
  title: string;
  contentSnippet: string;
  accessScope: string;
  verificationStatus: string;
  sourceRef: string;
  ownerName: string;
  similarityScore: number;
  updatedAt: string;
}

export interface RealtimeDeltaEvent {
  type:
    | 'connected'
    | 'activity:created'
    | 'project:updated'
    | 'issue:updated'
    | 'task:updated'
    | 'message:created'
    | 'presence:updated'
    | 'typing:updated'
    | 'knowledge:updated'
    | 'agent:updated'
    | 'member:updated'
    | 'studio:updated'
    | 'branch:created'
    | 'branch:updated'
    | 'server:updated'
    | 'autonomous:command_updated'
    | 'autonomous:task_updated'
    | 'autonomous:handoff_updated'
    | 'autonomous:supervision_tick'
    | 'autonomous:control_updated'
    | 'autonomous:usage_updated'
    | 'autonomous:tool_execution_updated';
  payload: Record<string, unknown>;
  timestamp: string;
}


