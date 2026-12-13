import { Router, type Response } from 'express';
import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  agentApprovals,
  agentPackets,
  agentProfiles,
  agentRuns,
  aiUsageLogs,
  auditEvents,
  autonomousControlState,
  autonomousTasks,
  branches,
  channelMembers,
  channels,
  dailyBriefs,
  documents,
  issueTransitions,
  issues,
  jobRoles,
  knowledgeRecords,
  knowledgeRelations,
  knowledgeSources,
  knowledgeVersions,
  meetingMinutes,
  memberships,
  messages,
  offices,
  organizations,
  projectMembers,
  projectTasks,
  projectTransitions,
  projects,
  serverComponents,
  studioPreferences,
  taskHandoffs,
} from '../db/schema.ts';
import {
  computeAllowedRoutes,
  hasPermission,
  requireAuth,
  requireOwner,
  requirePermission,
  safeJsonArray,
  type AuthRequest,
  type EffectiveActorContext,
} from '../middleware/auth.ts';
import {
  answerNeuralNetworkQuestion,
  generateDailyOwnerBrief,
  generateLearningDraftFromIssue,
  generateMeetingMinutes,
  runSpecialistAgent,
  type AgentContextItem,
  type NeuralQaContextNode,
} from './gemini.ts';
import { broadcastToOrganization, getOnlineMemberIds } from './realtime.ts';
import { getWorkforceEngineStats } from './autonomous/supervisionEngine.ts';
import {
  ACTIVE_PROJECT_STATUSES,
  ALL_ISSUE_STATUSES,
  ALL_PROJECT_STATUSES,
  ALL_TASK_STATUSES,
  OPEN_ISSUE_STATUSES,
  type CitationItem,
  type IssueStatus,
  type LiveAgentState,
  type LiveOfficeActor,
  type NeuralGraphEdge,
  type NeuralGraphNode,
  type PermissionKey,
  type ProjectStatus,
  type TaskStatus,
} from '../shared/types.ts';
import {
  autonomousRouter,
  handleApprovalDecisionSideEffect,
} from './autonomous/routes.ts';

export const apiRouter = Router();

function sendServerError(res: Response, label: string, error: unknown) {
  console.error(`[API Error] ${label}:`, error);
  res.status(500).json({
    error: 'Terjadi gangguan pada layanan Office AI. Silakan coba beberapa saat lagi.',
  });
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function getPermittedProjectIds(actor: EffectiveActorContext): Promise<Set<number> | null> {
  if (actor.effectiveIsOwner) return null; // null means unrestricted within org
  const rows = await db
    .select({ projectId: projectMembers.projectId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.organizationId, actor.organizationId),
        eq(projectMembers.memberId, actor.effectiveMemberId),
      ),
    );
  const owned = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.organizationId, actor.organizationId),
        eq(projects.ownerMemberId, actor.effectiveMemberId),
      ),
    );
  const set = new Set<number>();
  rows.forEach((r) => set.add(r.projectId));
  owned.forEach((r) => set.add(r.id));
  return set;
}

async function getPermittedChannelIds(actor: EffectiveActorContext): Promise<Set<number> | null> {
  if (actor.effectiveIsOwner) return null;
  const rows = await db
    .select({ channelId: channelMembers.channelId })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.organizationId, actor.organizationId),
        eq(channelMembers.memberId, actor.effectiveMemberId),
      ),
    );
  return new Set(rows.map((r) => r.channelId));
}

async function getChannelAccess(
  actor: EffectiveActorContext,
  channelId: number,
): Promise<{ isMember: boolean; canWrite: boolean }> {
  if (actor.effectiveIsOwner) return { isMember: true, canWrite: true };
  const [membershipRow] = await db
    .select({ canWrite: channelMembers.canWrite })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.organizationId, actor.organizationId),
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.memberId, actor.effectiveMemberId),
      ),
    );
  if (!membershipRow) return { isMember: false, canWrite: false };
  return { isMember: true, canWrite: Boolean(membershipRow.canWrite) };
}

function canActorInvokeAgent(
  actor: EffectiveActorContext,
  agent: typeof agentProfiles.$inferSelect,
): boolean {
  if (actor.effectiveIsOwner) return true;
  if (agent.assignedMemberId !== null && agent.assignedMemberId === actor.effectiveMemberId) {
    return true;
  }
  if (agent.code === 'AGT-HR') return hasPermission(actor, 'agents:invoke_hr');
  if (agent.code === 'AGT-PRJ') return hasPermission(actor, 'agents:invoke_project');
  if (agent.code === 'AGT-ADM') return hasPermission(actor, 'agents:invoke_admin');
  return hasPermission(actor, 'agents:approve');
}

function canReadDocument(
  actor: EffectiveActorContext,
  doc: typeof documents.$inferSelect,
  permittedProjectIds: Set<number> | null,
): boolean {
  if (actor.effectiveIsOwner) return true;
  if (doc.accessLevel === 'owner_only') return false;
  if (doc.accessLevel === 'office_pusat') return true;
  if (doc.accessLevel === 'department') {
    const allowedDepts = safeJsonArray(doc.allowedDepartmentsJson);
    return allowedDepts.includes(actor.effectiveDepartment);
  }
  if (doc.accessLevel === 'project_members' && doc.projectId) {
    return permittedProjectIds ? permittedProjectIds.has(doc.projectId) : true;
  }
  return false;
}

function canReadKnowledgeScope(
  actor: EffectiveActorContext,
  scope: string,
  projectId: number | null | undefined,
  permittedProjectIds: Set<number> | null,
): boolean {
  if (actor.effectiveIsOwner) return true;
  if (scope === 'owner_only') return false;
  if (scope === 'hr_scoped') return actor.effectiveDepartment === 'HR';
  if (scope === 'project_scoped' && projectId && permittedProjectIds) {
    return permittedProjectIds.has(projectId);
  }
  return true;
}

async function logActivity(params: {
  organizationId: number;
  projectId?: number | null;
  eventType: string;
  title: string;
  summary: string;
  actorName: string;
  sourceType: string;
  sourceId?: number | null;
  sourceLabel: string;
}) {
  const [inserted] = await db
    .insert(activityEvents)
    .values({
      organizationId: params.organizationId,
      projectId: params.projectId ?? null,
      eventType: params.eventType,
      title: params.title,
      summary: params.summary,
      actorName: params.actorName,
      sourceType: params.sourceType,
      sourceId: params.sourceId ?? null,
      sourceLabel: params.sourceLabel,
    })
    .returning();

  broadcastToOrganization(params.organizationId, {
    type: 'activity:created',
    payload: { activity: inserted },
  });
  return inserted;
}

async function logAudit(params: {
  organizationId: number;
  category: string;
  action: string;
  actor: EffectiveActorContext;
  targetType: string;
  targetLabel: string;
  detail: string;
}) {
  await db.insert(auditEvents).values({
    organizationId: params.organizationId,
    category: params.category,
    action: params.action,
    actorName: params.actor.effectiveName,
    actorRole: params.actor.effectiveIsOwner ? 'Owner' : params.actor.effectiveJobRoleName,
    targetType: params.targetType,
    targetLabel: params.targetLabel,
    detail: params.detail,
  });
}

// ============================================================================
// 1. SESSION & IDENTITY
// ============================================================================
apiRouter.get('/session', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, actor.organizationId));
    const [hq] = await db.select().from(offices).where(eq(offices.id, actor.officeId));
    const allMembers = await db
      .select()
      .from(memberships)
      .where(eq(memberships.organizationId, actor.organizationId));
    const roles = await db
      .select()
      .from(jobRoles)
      .where(eq(jobRoles.organizationId, actor.organizationId));
    const roleMap = new Map(roles.map((r) => [r.id, r]));

    const previewableMembers = actor.actualIsOwner
      ? allMembers.map((m) => {
          const r = roleMap.get(m.jobRoleId);
          return {
            id: m.id,
            fullName: m.fullName,
            jobRoleName: r?.name ?? 'Karyawan',
            department: r?.department ?? 'Office Pusat',
            isOwner: m.isOwner,
            accentColor: r?.accentColor ?? '#14B8A6',
          };
        })
      : [];

    res.json({
      organization: {
        id: org.id,
        name: org.name,
        industry: org.industry,
        ownerEmail: org.ownerEmail,
        retentionDays: org.retentionDays,
        notifyApprovals: org.notifyApprovals,
        notifyCriticalIssues: org.notifyCriticalIssues,
        notifyServiceIncidents: org.notifyServiceIncidents,
        notifyKnowledgeReviews: org.notifyKnowledgeReviews,
      },
      office: {
        id: hq.id,
        code: hq.code,
        name: hq.name,
        city: hq.city,
        country: hq.country,
        address: hq.address,
      },
      actualUser: {
        id: actor.actualUserId,
        uid: req.firebaseUser!.uid,
        email: req.firebaseUser!.email ?? actor.effectiveEmail,
        displayName: req.firebaseUser!.name ?? actor.effectiveName,
        photoUrl: req.firebaseUser!.picture ?? null,
        isOwner: actor.actualIsOwner,
        memberId: actor.actualMemberId,
      },
      effectiveMember: {
        id: actor.effectiveMemberId,
        fullName: actor.effectiveName,
        email: actor.effectiveEmail,
        isOwner: actor.effectiveIsOwner,
        jobRoleName: actor.effectiveJobRoleName,
        department: actor.effectiveDepartment,
        accentColor: actor.effectiveAccentColor,
        skills: actor.effectiveSkills,
        permissions: actor.effectiveIsOwner ? ['*'] : Array.from(actor.effectivePermissions),
        officeZone: actor.effectiveOfficeZone,
        currentActivity: actor.effectiveCurrentActivity,
      },
      isPreviewing: actor.isPreviewing,
      previewableMembers,
      allowedRoutes: computeAllowedRoutes(actor),
    });
  } catch (error) {
    sendServerError(res, 'GET /session', error);
  }
});

// ============================================================================
// 2. DASHBOARD OWNER
// ============================================================================
apiRouter.get('/dashboard', requireAuth, requirePermission('dashboard:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const period = typeof req.query['period'] === 'string' ? req.query['period'] : '30d';
    const customFrom = typeof req.query['from'] === 'string' ? req.query['from'] : '';
    const customTo = typeof req.query['to'] === 'string' ? req.query['to'] : '';

    const now = new Date();
    let fromDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    let toDate = now;

    if (period === '7d') {
      fromDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (period === '90d') {
      fromDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    } else if (period === 'custom' && customFrom) {
      const parsedFrom = new Date(customFrom);
      if (!Number.isNaN(parsedFrom.getTime())) fromDate = parsedFrom;
      if (customTo) {
        const parsedTo = new Date(customTo);
        if (!Number.isNaN(parsedTo.getTime())) {
          parsedTo.setHours(23, 59, 59, 999);
          toDate = parsedTo;
        }
      }
    }

    const [
      allProjects,
      allIssues,
      allMembers,
      allApprovals,
      allKnowledge,
      allRelations,
      periodActivities,
      components,
      allAgents,
      allAutoTasks,
      controlRows,
      periodAiUsage,
    ] = await Promise.all([
      db.select().from(projects).where(eq(projects.organizationId, actor.organizationId)),
      db.select().from(issues).where(eq(issues.organizationId, actor.organizationId)),
      db.select().from(memberships).where(eq(memberships.organizationId, actor.organizationId)),
      db.select().from(agentApprovals).where(eq(agentApprovals.organizationId, actor.organizationId)),
      db.select().from(knowledgeRecords).where(eq(knowledgeRecords.organizationId, actor.organizationId)),
      db.select().from(knowledgeRelations).where(eq(knowledgeRelations.organizationId, actor.organizationId)),
      db
        .select()
        .from(activityEvents)
        .where(
          and(
            eq(activityEvents.organizationId, actor.organizationId),
            gte(activityEvents.createdAt, fromDate),
            lte(activityEvents.createdAt, toDate),
          ),
        )
        .orderBy(desc(activityEvents.createdAt))
        .limit(40),
      db.select().from(serverComponents).where(eq(serverComponents.organizationId, actor.organizationId)),
      db.select().from(agentProfiles).where(eq(agentProfiles.organizationId, actor.organizationId)),
      db.select().from(autonomousTasks).where(eq(autonomousTasks.organizationId, actor.organizationId)),
      db
        .select()
        .from(autonomousControlState)
        .where(eq(autonomousControlState.organizationId, actor.organizationId)),
      db
        .select()
        .from(aiUsageLogs)
        .where(
          and(
            eq(aiUsageLogs.organizationId, actor.organizationId),
            gte(aiUsageLogs.createdAt, fromDate),
            lte(aiUsageLogs.createdAt, toDate),
          ),
        ),
    ]);

    const memberMap = new Map(allMembers.map((m) => [m.id, m]));
    const permittedProjectIdsForDash = await getPermittedProjectIds(actor);
    const scopedAutoTasks = allAutoTasks.filter(
      (t) =>
        actor.effectiveIsOwner ||
        !t.projectId ||
        !permittedProjectIdsForDash ||
        permittedProjectIdsForDash.has(t.projectId),
    );
    const canSeeAiCost = actor.effectiveIsOwner || hasPermission(actor, 'audit:read');
    const scopedUsage = canSeeAiCost ? periodAiUsage : [];
    const controlRow = controlRows[0];
    const engineStats = getWorkforceEngineStats();
    const nowMs = now.getTime();
    const activeAgentsList = allAgents
      .map((ag) => {
        const activeTasksCount = scopedAutoTasks.filter(
          (t) =>
            t.assignedAgentId === ag.id &&
            ['ACCEPTED', 'IN_PROGRESS', 'REVIEW'].includes(t.status),
        ).length;
        return {
          id: ag.id,
          name: ag.name,
          roleTitle: ag.roleTitle,
          department: ag.department,
          liveState: ag.liveState || 'Idle',
          currentActivity: ag.currentActivity,
          activeTasksCount,
          maxConcurrentTasks: Math.max(1, ag.maxConcurrentTasks ?? 1),
        };
      })
      .filter(
        (ag) =>
          ag.activeTasksCount > 0 ||
          (ag.liveState !== 'Idle' && ag.liveState !== 'Completed'),
      );
    const workforceSummary = {
      activeAgents: activeAgentsList,
      activeTasksCount: scopedAutoTasks.filter((t) =>
        ['ACCEPTED', 'IN_PROGRESS', 'REVIEW'].includes(t.status),
      ).length,
      waitingTasksCount: scopedAutoTasks.filter((t) =>
        ['PENDING', 'ASSIGNED', 'NEEDS_APPROVAL'].includes(t.status),
      ).length,
      failedOrBlockedCount: scopedAutoTasks.filter((t) =>
        ['FAILED', 'BLOCKED'].includes(t.status),
      ).length,
      overdueTasksCount: scopedAutoTasks.filter(
        (t) =>
          !['COMPLETED', 'CANCELLED'].includes(t.status) &&
          t.deadlineAt !== null &&
          t.deadlineAt.getTime() < nowMs,
      ).length,
      completedTasksCount: scopedAutoTasks.filter((t) => t.status === 'COMPLETED').length,
      inFlightCount: engineStats.inFlightCount,
      maxConcurrentTasks: controlRow?.maxConcurrentTasks ?? 3,
      isPaused: controlRow?.isPaused ?? false,
      emergencyStopped: controlRow?.emergencyStopped ?? false,
      totalDurationMs: scopedAutoTasks.reduce((acc, t) => acc + (t.totalDurationMs ?? 0), 0),
      totalAiCalls: scopedUsage.length,
      totalAiTokens: scopedUsage.reduce((acc, u) => acc + (u.totalTokens ?? 0), 0),
      totalEstimatedCostUsd: Number(
        scopedUsage.reduce((acc, u) => acc + (Number(u.estimatedCostUsd) || 0), 0).toFixed(6),
      ),
    };

    // Blueprint definitions:
    // Active projects = Berjalan + Terhambat + Ditinjau
    const activeProjectList = allProjects.filter((p) =>
      ACTIVE_PROJECT_STATUSES.includes(p.status as ProjectStatus),
    );
    const plannedProjectsCount = allProjects.filter((p) => p.status === 'Direncanakan').length;

    // Open issues = Baru + Sedang ditangani + Menunggu + Terselesaikan (exclude Duplikat)
    const openIssueList = allIssues.filter((i) =>
      OPEN_ISSUE_STATUSES.includes(i.status as IssueStatus),
    );
    const duplicateCount = allIssues.filter((i) => i.status === 'Duplikat').length;

    const pendingApprovalsList = allApprovals.filter((a) => a.status === 'Menunggu');
    const pendingDraftsList = allKnowledge.filter((k) => k.verificationStatus === 'draft');
    const pendingAiRelationsList = allRelations.filter((r) => r.verificationStatus === 'ai_proposed');

    const newLearningsCount = allKnowledge.filter(
      (k) =>
        k.nodeType === 'learning' &&
        k.verificationStatus === 'verified' &&
        k.approvedAt &&
        k.approvedAt >= fromDate &&
        k.approvedAt <= toDate,
    ).length;

    const attentionItems: Array<{
      id: string;
      kind: 'approval' | 'critical_issue' | 'learning_draft' | 'ai_relation';
      title: string;
      subtitle: string;
      severity: 'info' | 'warning' | 'critical';
      targetRoute: string;
      targetId?: number;
      createdAt: string;
    }> = [];

    for (const ap of pendingApprovalsList) {
      attentionItems.push({
        id: `approval-${ap.id}`,
        kind: 'approval',
        title: ap.title,
        subtitle: `${ap.actionType} · Diajukan oleh ${ap.requestedByName}`,
        severity: 'warning',
        targetRoute: 'office-pusat',
        targetId: ap.id,
        createdAt: ap.createdAt.toISOString(),
      });
    }

    for (const iss of openIssueList.filter((i) => i.severity === 'Kritis' || i.severity === 'Tinggi')) {
      attentionItems.push({
        id: `issue-${iss.id}`,
        kind: 'critical_issue',
        title: `${iss.code}: ${iss.title}`,
        subtitle: `Prioritas ${iss.severity} · Status ${iss.status}`,
        severity: iss.severity === 'Kritis' ? 'critical' : 'warning',
        targetRoute: 'office-pusat',
        targetId: iss.id,
        createdAt: iss.updatedAt.toISOString(),
      });
    }

    for (const dr of pendingDraftsList) {
      attentionItems.push({
        id: `draft-${dr.id}`,
        kind: 'learning_draft',
        title: dr.title,
        subtitle: `Draf Pembelajaran (${dr.code}) menunggu pengesahan Owner`,
        severity: 'info',
        targetRoute: 'neural-network',
        targetId: dr.id,
        createdAt: dr.createdAt.toISOString(),
      });
    }

    for (const rel of pendingAiRelationsList) {
      attentionItems.push({
        id: `rel-${rel.id}`,
        kind: 'ai_relation',
        title: `Usulan AI: ${rel.fromLabel} → ${rel.relationType} → ${rel.toLabel}`,
        subtitle: `Sumber: ${rel.sourceTitle}`,
        severity: 'info',
        targetRoute: 'neural-network',
        targetId: rel.id,
        createdAt: rel.createdAt.toISOString(),
      });
    }

    const degradedCount = components.filter((c) => c.status === 'Terdegradasi').length;
    const downCount = components.filter((c) => c.status === 'Gangguan').length;
    const overallStatus = downCount > 0 ? 'Gangguan' : degradedCount > 0 ? 'Terdegradasi' : 'Normal';

    const notifications: Array<{
      id: string;
      category: 'Persetujuan' | 'Isu Penting' | 'Gangguan Layanan' | 'Tinjauan';
      title: string;
      detail: string;
      route: string;
      createdAt: string;
    }> = [];

    pendingApprovalsList.forEach((a) =>
      notifications.push({
        id: `n-ap-${a.id}`,
        category: 'Persetujuan',
        title: a.title,
        detail: a.summary,
        route: 'office-pusat',
        createdAt: a.createdAt.toISOString(),
      }),
    );

    openIssueList
      .filter((i) => i.severity === 'Kritis')
      .forEach((i) =>
        notifications.push({
          id: `n-is-${i.id}`,
          category: 'Isu Penting',
          title: `${i.code} · ${i.title}`,
          detail: i.description,
          route: 'office-pusat',
          createdAt: i.updatedAt.toISOString(),
        }),
      );

    components
      .filter((c) => c.status !== 'Normal')
      .forEach((c) =>
        notifications.push({
          id: `n-sv-${c.id}`,
          category: 'Gangguan Layanan',
          title: `${c.name} (${c.status})`,
          detail: c.incidentDetail ?? c.summaryNote,
          route: 'server-pusat',
          createdAt: c.lastCheckedAt.toISOString(),
        }),
      );

    pendingDraftsList.forEach((d) =>
      notifications.push({
        id: `n-dr-${d.id}`,
        category: 'Tinjauan',
        title: d.title,
        detail: d.summary,
        route: 'neural-network',
        createdAt: d.createdAt.toISOString(),
      }),
    );

    res.json({
      period,
      fromDate: fromDate.toISOString(),
      toDate: toDate.toISOString(),
      lastUpdatedAt: now.toISOString(),
      metrics: {
        activeProjects: activeProjectList.length,
        plannedProjects: plannedProjectsCount,
        openIssues: openIssueList.length,
        duplicateIssuesExcluded: duplicateCount,
        ownerReviews:
          pendingApprovalsList.length + pendingDraftsList.length + pendingAiRelationsList.length,
        pendingApprovals: pendingApprovalsList.length,
        pendingKnowledgeDrafts: pendingDraftsList.length,
        pendingAiRelations: pendingAiRelationsList.length,
        newLearnings: newLearningsCount,
        companyActivities: periodActivities.length,
      },
      attentionItems: attentionItems.slice(0, 12),
      runningProjects: activeProjectList.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        status: p.status,
        ownerName: p.ownerMemberId ? memberMap.get(p.ownerMemberId)?.fullName ?? 'Office Pusat' : 'Office Pusat',
        departmentScope: p.departmentScope,
        blockerNote: p.blockerNote,
        openIssueCount: openIssueList.filter((i) => i.projectId === p.id).length,
        targetDate: p.targetDate,
      })),
      recentActivities: periodActivities.slice(0, 15).map((a) => ({
        ...a,
        createdAt: a.createdAt.toISOString(),
      })),
      serverSummary: {
        overallStatus,
        degradedCount,
        downCount,
        lastCheckedAt: components[0]?.lastCheckedAt.toISOString() ?? now.toISOString(),
        components: components.map((c) => ({
          ...c,
          lastCheckedAt: c.lastCheckedAt.toISOString(),
        })),
      },
      notifications: notifications.slice(0, 12),
      workforceSummary,
    });
  } catch (error) {
    sendServerError(res, 'GET /dashboard', error);
  }
});

// ============================================================================
// 3. OFFICE PUSAT & LIVE 2D/3D OFFICE AI
// ============================================================================
apiRouter.get('/office-pusat', requireAuth, requirePermission('office:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const permittedProjectIds = await getPermittedProjectIds(actor);
    const requestedOfficeId =
      typeof req.query['officeId'] === 'string' && Number.isInteger(Number(req.query['officeId']))
        ? Number(req.query['officeId'])
        : null;

    const [
      hqList,
      branchList,
      roleList,
      memberList,
      projectList,
      projectMemberList,
      projectTransitionList,
      issueList,
      issueTransitionList,
      docList,
      agentList,
      runList,
      packetList,
      approvalList,
      channelList,
      taskList,
      studioPrefList,
      autoTaskList,
      handoffList,
    ] = await Promise.all([
      db.select().from(offices).where(eq(offices.organizationId, actor.organizationId)),
      db
        .select()
        .from(branches)
        .where(eq(branches.organizationId, actor.organizationId))
        .orderBy(desc(branches.createdAt)),
      db.select().from(jobRoles).where(eq(jobRoles.organizationId, actor.organizationId)),
      db.select().from(memberships).where(eq(memberships.organizationId, actor.organizationId)),
      db
        .select()
        .from(projects)
        .where(eq(projects.organizationId, actor.organizationId))
        .orderBy(desc(projects.updatedAt)),
      db.select().from(projectMembers).where(eq(projectMembers.organizationId, actor.organizationId)),
      db
        .select()
        .from(projectTransitions)
        .where(eq(projectTransitions.organizationId, actor.organizationId))
        .orderBy(desc(projectTransitions.createdAt)),
      db
        .select()
        .from(issues)
        .where(eq(issues.organizationId, actor.organizationId))
        .orderBy(desc(issues.updatedAt)),
      db
        .select()
        .from(issueTransitions)
        .where(eq(issueTransitions.organizationId, actor.organizationId))
        .orderBy(desc(issueTransitions.createdAt)),
      db
        .select()
        .from(documents)
        .where(eq(documents.organizationId, actor.organizationId))
        .orderBy(desc(documents.updatedAt)),
      db.select().from(agentProfiles).where(eq(agentProfiles.organizationId, actor.organizationId)),
      db
        .select()
        .from(agentRuns)
        .where(eq(agentRuns.organizationId, actor.organizationId))
        .orderBy(desc(agentRuns.createdAt))
        .limit(30),
      db
        .select()
        .from(agentPackets)
        .where(eq(agentPackets.organizationId, actor.organizationId))
        .orderBy(desc(agentPackets.createdAt)),
      db
        .select()
        .from(agentApprovals)
        .where(eq(agentApprovals.organizationId, actor.organizationId))
        .orderBy(desc(agentApprovals.createdAt)),
      db.select().from(channels).where(eq(channels.organizationId, actor.organizationId)),
      db
        .select()
        .from(projectTasks)
        .where(eq(projectTasks.organizationId, actor.organizationId))
        .orderBy(desc(projectTasks.updatedAt)),
      db
        .select()
        .from(studioPreferences)
        .where(eq(studioPreferences.organizationId, actor.organizationId)),
      db
        .select()
        .from(autonomousTasks)
        .where(eq(autonomousTasks.organizationId, actor.organizationId))
        .orderBy(desc(autonomousTasks.updatedAt))
        .limit(60),
      db
        .select()
        .from(taskHandoffs)
        .where(eq(taskHandoffs.organizationId, actor.organizationId))
        .orderBy(desc(taskHandoffs.createdAt))
        .limit(20),
    ]);

    const hqOffice = hqList.find((o) => o.isHeadquarters) ?? hqList[0];
    const activeOffice =
      (requestedOfficeId ? hqList.find((o) => o.id === requestedOfficeId) : null) ?? hqOffice;
    const isFilteringBranch = activeOffice && !activeOffice.isHeadquarters;

    const roleMap = new Map(roleList.map((r) => [r.id, r]));
    const memberMap = new Map(memberList.map((m) => [m.id, m]));
    const projectMap = new Map(projectList.map((p) => [p.id, p]));
    const channelByProject = new Map<number, number>();
    channelList.forEach((c) => {
      if (c.projectId) channelByProject.set(c.projectId, c.id);
    });
    const generalChannelId =
      channelList.find((c) => c.officeId === activeOffice?.id && c.channelType === 'general')?.id ??
      channelList.find((c) => c.channelType === 'general')?.id ??
      null;

    // Filter projects, issues, documents by deny-by-default permissions (and branch office if selected)
    const officeProjects = isFilteringBranch
      ? projectList.filter((p) => p.officeId === activeOffice.id)
      : projectList;

    const visibleProjects = hasPermission(actor, 'projects:read')
      ? officeProjects.filter((p) => !permittedProjectIds || permittedProjectIds.has(p.id))
      : [];

    const visibleProjectIdSet = new Set(visibleProjects.map((p) => p.id));

    const visibleIssues = hasPermission(actor, 'issues:read')
      ? issueList.filter((i) => {
          const belongsToOffice = !isFilteringBranch || projectMap.get(i.projectId)?.officeId === activeOffice.id;
          return belongsToOffice && (actor.effectiveIsOwner || visibleProjectIdSet.has(i.projectId));
        })
      : [];

    const visibleDocs = hasPermission(actor, 'documents:read')
      ? docList.filter(
          (d) =>
            (!isFilteringBranch || d.officeId === activeOffice.id) &&
            canReadDocument(actor, d, permittedProjectIds),
        )
      : [];

    const visibleTasks = hasPermission(actor, 'projects:read')
      ? taskList.filter((t) => {
          const belongsToOffice = !isFilteringBranch || t.officeId === activeOffice.id;
          const allowedProj = !t.projectId || actor.effectiveIsOwner || visibleProjectIdSet.has(t.projectId);
          return belongsToOffice && allowedProj;
        })
      : [];

    // Filter studio members for selected building (always include Owner or branch PIC in branch view so studio isn't empty)
    const matchingBranch = isFilteringBranch
      ? branchList.find((b) => b.activatedOfficeId === activeOffice.id)
      : null;
    const officeMembers = isFilteringBranch
      ? memberList.filter(
          (m) =>
            m.officeId === activeOffice.id ||
            m.isOwner ||
            (matchingBranch?.picMemberId && m.id === matchingBranch.picMemberId),
        )
      : memberList;

    const onlineIds = new Set(getOnlineMemberIds(actor.organizationId));
    const agentById = new Map(agentList.map((a) => [a.id, a]));
    const agentByMemberId = new Map<number, typeof agentList[number]>();
    agentList.forEach((a) => {
      if (a.assignedMemberId) agentByMemberId.set(a.assignedMemberId, a);
    });

    const officeMemberIds = new Set(officeMembers.map((m) => m.id));
    const officeAgents = isFilteringBranch
      ? agentList.filter((a) => !a.assignedMemberId || officeMemberIds.has(a.assignedMemberId))
      : agentList;

    const liveActors: LiveOfficeActor[] = [
      ...officeMembers.map((m, idx) => {
        const role = roleMap.get(m.jobRoleId);
        const activePrj = m.activeProjectId ? projectMap.get(m.activeProjectId) : null;
        const linkedAgent =
          (m.assignedAgentId ? agentById.get(m.assignedAgentId) : undefined) ??
          agentByMemberId.get(m.id);
        return {
          id: `human-${m.id}`,
          kind: 'human' as const,
          entityId: m.id,
          name: m.fullName,
          roleName: role?.name ?? 'Karyawan',
          department: role?.department ?? 'Office Pusat',
          accentColor: role?.accentColor ?? '#14B8A6',
          isOwner: m.isOwner,
          skills: safeJsonArray(m.skillsJson),
          officeZone: m.officeZone,
          deskSlot: m.deskSlot ?? (m.isOwner ? 0 : idx),
          avatarStyle: m.avatarStyle || 'teal',
          assignedAgentId: linkedAgent?.id ?? null,
          assignedAgentName: linkedAgent?.name ?? null,
          currentActivity: m.currentActivity,
          activeProjectId: activePrj && visibleProjectIdSet.has(activePrj.id) ? activePrj.id : null,
          activeProjectName: activePrj && visibleProjectIdSet.has(activePrj.id) ? activePrj.name : null,
          channelId:
            (activePrj && channelByProject.get(activePrj.id)) || generalChannelId,
          statusLabel: onlineIds.has(m.id) ? 'Daring di Office AI' : `Aktif di ${activeOffice?.name ?? 'Office Pusat'}`,
        };
      }),
      ...officeAgents.map((a) => {
        const role = roleMap.get(a.jobRoleId);
        const ownerMember = a.assignedMemberId ? memberMap.get(a.assignedMemberId) : undefined;
        const activeAutoTask = autoTaskList.find(
          (t) =>
            t.assignedAgentId === a.id &&
            ['ACCEPTED', 'IN_PROGRESS', 'REVIEW', 'NEEDS_APPROVAL', 'BLOCKED'].includes(t.status),
        );
        const realLiveState = (a.liveState || 'Idle') as LiveAgentState;
        return {
          id: `agent-${a.id}`,
          kind: 'agent' as const,
          entityId: a.id,
          name: a.name,
          roleName: a.roleTitle,
          department: a.department || role?.department || 'Agen Spesialis',
          accentColor: '#2DD4BF',
          skills: safeJsonArray(a.skillsJson),
          permissions: safeJsonArray(a.dataPermissionsJson),
          actionPermissions: safeJsonArray(a.actionPermissionsJson),
          officeZone: a.officeZone,
          assignedMemberId: ownerMember?.id ?? null,
          assignedMemberName: ownerMember?.fullName ?? null,
          currentActivity: a.currentActivity,
          liveState: realLiveState,
          activeTaskCode: activeAutoTask?.code ?? null,
          activeProjectId: activeAutoTask?.projectId ?? null,
          activeProjectName: activeAutoTask?.projectId
            ? (projectMap.get(activeAutoTask.projectId)?.name ?? null)
            : null,
          channelId: activeAutoTask?.channelId ?? generalChannelId,
          statusLabel: `Agen AI · ${realLiveState}`,
        };
      }),
    ];

    const prefRow = studioPrefList.find((p) => p.officeId === activeOffice?.id) ?? studioPrefList[0];
    const resolvedStudioPreferences = {
      officeId: activeOffice?.id ?? actor.officeId,
      themePreset: prefRow?.themePreset ?? 'Ungu Muda & Abu',
      wallHex: prefRow?.wallHex ?? '#C8BDD8',
      floorHex: prefRow?.floorHex ?? '#D2D5DA',
      backdropHex: prefRow?.backdropHex ?? '#090B10',
      brightness: prefRow ? Number(prefRow.brightness) || 0.82 : 0.82,
      updatedByName: prefRow?.updatedByName ?? 'Owner',
      updatedAt: prefRow?.updatedAt.toISOString(),
    };

    const whiteboardStats = {
      officeName: activeOffice?.name ?? 'Office Pusat',
      runningCount: visibleProjects.filter((p) => p.status === 'Berjalan' || p.status === 'Ditinjau').length,
      blockedCount: visibleProjects.filter((p) => p.status === 'Terhambat').length,
      doneCount: visibleProjects.filter((p) => p.status === 'Selesai').length,
      openIssuesCount: visibleIssues.filter((i) => OPEN_ISSUE_STATUSES.includes(i.status as IssueStatus)).length,
      pendingApprovalsCount: approvalList.filter((a) => a.status === 'Menunggu').length,
      openTasksCount: visibleTasks.filter((t) => t.status !== 'Selesai').length,
      topProjects: visibleProjects.slice(0, 3).map((p) => ({
        code: p.code,
        name: p.name,
        status: p.status,
      })),
    };

    const buildings = hqList.map((o) => ({
      id: o.id,
      code: o.code,
      name: o.name,
      city: o.city,
      country: o.country,
      isHeadquarters: o.isHeadquarters,
      memberCount: memberList.filter((m) => m.officeId === o.id).length,
      projectCount: projectList.filter((p) => p.officeId === o.id).length,
    }));

    res.json({
      office: activeOffice,
      buildings,
      studioPreferences: resolvedStudioPreferences,
      whiteboardStats,
      branches: branchList.map((b) => ({
        ...b,
        picName: b.picMemberId ? memberMap.get(b.picMemberId)?.fullName ?? null : null,
        createdAt: b.createdAt.toISOString(),
      })),
      jobRoles: roleList.map((r) => ({
        id: r.id,
        name: r.name,
        department: r.department,
        accentColor: r.accentColor,
        defaultSkills: safeJsonArray(r.defaultSkillsJson),
        responsibilities: r.responsibilities,
      })),
      liveActors,
      members: memberList.map((m, idx) => {
        const r = roleMap.get(m.jobRoleId);
        const linkedAgent =
          (m.assignedAgentId ? agentById.get(m.assignedAgentId) : undefined) ??
          agentByMemberId.get(m.id);
        return {
          id: m.id,
          officeId: m.officeId,
          fullName: m.fullName,
          email: m.email,
          isOwner: m.isOwner,
          jobRoleId: m.jobRoleId,
          jobRoleName: r?.name ?? 'Karyawan',
          department: r?.department ?? 'Office Pusat',
          accentColor: r?.accentColor ?? '#14B8A6',
          avatarStyle: m.avatarStyle || 'teal',
          skills: safeJsonArray(m.skillsJson),
          permissions: m.isOwner ? ['*'] : safeJsonArray(m.permissionsJson),
          officeZone: m.officeZone,
          deskSlot: m.deskSlot ?? (m.isOwner ? 0 : idx),
          assignedAgentId: linkedAgent?.id ?? null,
          assignedAgentName: linkedAgent?.name ?? null,
          assignedAgentCode: linkedAgent?.code ?? null,
          assignedAgentRoleTitle: linkedAgent?.roleTitle ?? null,
          assignedAgentSkills: linkedAgent ? safeJsonArray(linkedAgent.skillsJson) : [],
          assignedAgentDataPermissions: linkedAgent ? safeJsonArray(linkedAgent.dataPermissionsJson) : [],
          assignedAgentActionPermissions: linkedAgent ? safeJsonArray(linkedAgent.actionPermissionsJson) : [],
          currentActivity: m.currentActivity,
        };
      }),
      projects: visibleProjects.map((p) => ({
        ...p,
        ownerName: p.ownerMemberId ? memberMap.get(p.ownerMemberId)?.fullName ?? 'Office Pusat' : 'Office Pusat',
        channelId: channelByProject.get(p.id) ?? null,
        team: projectMemberList
          .filter((pm) => pm.projectId === p.id)
          .map((pm) => {
            const mem = memberMap.get(pm.memberId);
            const role = mem ? roleMap.get(mem.jobRoleId) : undefined;
            return {
              memberId: pm.memberId,
              fullName: mem?.fullName ?? 'Anggota',
              department: role?.department ?? 'Office Pusat',
              domainRole: pm.domainRole,
              authorityScope: pm.authorityScope,
            };
          }),
        transitions: projectTransitionList
          .filter((t) => t.projectId === p.id)
          .map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })),
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
      })),
      tasks: visibleTasks.map((t) => {
        const prj = t.projectId ? projectMap.get(t.projectId) : null;
        const linkedAgent = t.assignedAgentId ? agentById.get(t.assignedAgentId) : null;
        return {
          ...t,
          projectCode: prj?.code ?? null,
          projectName: prj?.name ?? null,
          assignedAgentName: linkedAgent?.name ?? null,
          assigneeName: t.assigneeMemberId
            ? memberMap.get(t.assigneeMemberId)?.fullName ?? 'Belum ditetapkan'
            : linkedAgent?.name ?? 'Belum ditetapkan',
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
        };
      }),
      issues: visibleIssues.map((i) => ({
        ...i,
        projectName: projectMap.get(i.projectId)?.name ?? 'Proyek',
        projectCode: projectMap.get(i.projectId)?.code ?? 'PRJ',
        assigneeName: i.assigneeMemberId ? memberMap.get(i.assigneeMemberId)?.fullName ?? 'Belum ditetapkan' : 'Belum ditetapkan',
        reporterName: i.reporterMemberId ? memberMap.get(i.reporterMemberId)?.fullName ?? 'Office Pusat' : 'Office Pusat',
        duplicateOfCode: i.duplicateOfIssueId
          ? issueList.find((x) => x.id === i.duplicateOfIssueId)?.code ?? null
          : null,
        transitions: issueTransitionList
          .filter((t) => t.issueId === i.id)
          .map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })),
        createdAt: i.createdAt.toISOString(),
        updatedAt: i.updatedAt.toISOString(),
      })),
      documents: visibleDocs.map((d) => ({
        ...d,
        ownerName: d.ownerMemberId ? memberMap.get(d.ownerMemberId)?.fullName ?? 'Office Pusat' : 'Office Pusat',
        allowedDepartments: safeJsonArray(d.allowedDepartmentsJson),
        projectCode: d.projectId ? projectMap.get(d.projectId)?.code ?? null : null,
        createdAt: d.createdAt.toISOString(),
        updatedAt: d.updatedAt.toISOString(),
      })),
      agents: agentList.map((a) => ({
        id: a.id,
        code: a.code,
        name: a.name,
        roleTitle: a.roleTitle,
        description: a.description,
        status: a.status,
        skills: safeJsonArray(a.skillsJson),
        dataPermissions: safeJsonArray(a.dataPermissionsJson),
        actionPermissions: safeJsonArray(a.actionPermissionsJson),
        requiresOwnerApprovalFor: safeJsonArray(a.requiresOwnerApprovalForJson),
        assignedMemberId: a.assignedMemberId ?? null,
        assignedMemberName: a.assignedMemberId ? memberMap.get(a.assignedMemberId)?.fullName ?? null : null,
        officeZone: a.officeZone,
        currentActivity: a.currentActivity,
        canInvoke:
          actor.effectiveIsOwner ||
          (a.assignedMemberId !== null && a.assignedMemberId === actor.effectiveMemberId) ||
          (a.code === 'AGT-HR' && hasPermission(actor, 'agents:invoke_hr')) ||
          (a.code === 'AGT-PRJ' && hasPermission(actor, 'agents:invoke_project')) ||
          (a.code === 'AGT-ADM' && hasPermission(actor, 'agents:invoke_admin')),
      })),
      agentRuns: runList
        .filter((r) => actor.effectiveIsOwner || r.callerMemberId === actor.effectiveMemberId)
        .map((r) => ({
          ...r,
          agentName: agentList.find((a) => a.id === r.agentId)?.name ?? 'Agen AI',
          sources: parseJsonSafe<CitationItem[]>(r.sourcesJson, []),
          createdAt: r.createdAt.toISOString(),
        })),
      agentPackets: [
        ...packetList.map((p) => ({
          ...p,
          fromAgentName: agentList.find((a) => a.id === p.fromAgentId)?.name ?? 'Agen',
          toAgentName: agentList.find((a) => a.id === p.toAgentId)?.name ?? 'Agen',
          sources: parseJsonSafe<CitationItem[]>(p.sourcesJson, []),
          reviewedAt: p.reviewedAt?.toISOString() ?? null,
          createdAt: p.createdAt.toISOString(),
        })),
        ...handoffList
          .filter((h) => h.status !== 'REJECTED')
          .map((h) => ({
            id: 100000 + h.id,
            organizationId: h.organizationId,
            fromAgentId: h.fromAgentId,
            toAgentId: h.toAgentId,
            purpose: `Handoff: ${h.objective}`,
            summary: h.contextSummary,
            requestDetail: h.instructions,
            sourcesJson: h.sourceRefsJson,
            permissionScope: 'Autonomous Handoff',
            approvalStatus: h.status === 'COMPLETED' ? 'Disetujui' : 'Menunggu',
            reviewedByName: null,
            fromAgentName: agentList.find((a) => a.id === h.fromAgentId)?.name ?? 'Agen',
            toAgentName: agentList.find((a) => a.id === h.toAgentId)?.name ?? 'Agen',
            sources: [],
            reviewedAt: null,
            createdAt: h.createdAt.toISOString(),
          })),
      ],
      agentApprovals: actor.effectiveIsOwner || hasPermission(actor, 'agents:approve')
        ? approvalList.map((ap) => ({
            ...ap,
            agentName: agentList.find((a) => a.id === ap.agentId)?.name ?? 'Agen AI',
            reviewedAt: ap.reviewedAt?.toISOString() ?? null,
            createdAt: ap.createdAt.toISOString(),
          }))
        : [],
      lastUpdatedAt: new Date().toISOString(),
    });
  } catch (error) {
    sendServerError(res, 'GET /office-pusat', error);
  }
});

// ============================================================================
// 4. PROJECTS & ISSUES (with mandatory reasons + auto learning draft)
// ============================================================================
apiRouter.post('/projects', requireAuth, requirePermission('projects:write'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const {
      name,
      summary,
      status = 'Direncanakan',
      departmentScope = 'Lintas Divisi',
      targetDate,
      createChannel = true,
      assignments = [],
    } = req.body as {
      name?: string;
      summary?: string;
      status?: ProjectStatus;
      departmentScope?: string;
      targetDate?: string;
      createChannel?: boolean;
      assignments?: Array<{ memberId: number; domainRole: string; authorityScope: string }>;
    };

    if (!name?.trim() || !summary?.trim()) {
      res.status(400).json({ error: 'Nama dan ringkasan proyek wajib diisi.' });
      return;
    }
    if (!ALL_PROJECT_STATUSES.includes(status)) {
      res.status(400).json({ error: 'Status proyek tidak valid.' });
      return;
    }

    const existing = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.organizationId, actor.organizationId));
    const code = `PRJ-${String(existing.length + 1).padStart(3, '0')}`;

    const [created] = await db
      .insert(projects)
      .values({
        organizationId: actor.organizationId,
        officeId: actor.officeId,
        code,
        name: name.trim(),
        summary: summary.trim(),
        status,
        ownerMemberId: actor.effectiveMemberId,
        departmentScope: departmentScope.trim() || 'Lintas Divisi',
        targetDate: targetDate || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
      })
      .returning();

    // Ensure creator and assigned members are recorded with domain authority
    const memberIdsToInclude = new Set<number>([actor.effectiveMemberId]);
    const validAssignments = Array.isArray(assignments) ? assignments : [];

    if (validAssignments.length === 0) {
      await db.insert(projectMembers).values({
        organizationId: actor.organizationId,
        projectId: created.id,
        memberId: actor.effectiveMemberId,
        domainRole: 'Penanggung Jawab Proyek',
        authorityScope: 'Koordinasi lintas bidang dan pembaruan status proyek',
      });
    } else {
      for (const a of validAssignments) {
        if (!Number.isInteger(a.memberId)) continue;
        memberIdsToInclude.add(a.memberId);
        await db.insert(projectMembers).values({
          organizationId: actor.organizationId,
          projectId: created.id,
          memberId: a.memberId,
          domainRole: a.domainRole?.trim() || 'Anggota Bidang',
          authorityScope: a.authorityScope?.trim() || 'Pelaksanaan tugas sesuai bidang profesi',
        });
      }
    }

    let createdChannelId: number | null = null;
    if (createChannel) {
      const slug = `proyek-${code.toLowerCase()}-${Date.now().toString().slice(-3)}`;
      const [ch] = await db
        .insert(channels)
        .values({
          organizationId: actor.organizationId,
          officeId: actor.officeId,
          slug,
          name: `Proyek: ${created.name}`,
          channelType: 'project',
          projectId: created.id,
          department: created.departmentScope,
          description: `Ruang koordinasi lintas bidang untuk proyek ${code} — ${created.summary}`,
          isPrivate: false,
        })
        .returning();
      createdChannelId = ch.id;

      // Always add Owner + assigned project members to channel
      const orgOwners = await db
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.organizationId, actor.organizationId), eq(memberships.isOwner, true)));
      orgOwners.forEach((o) => memberIdsToInclude.add(o.id));

      for (const mid of memberIdsToInclude) {
        await db.insert(channelMembers).values({
          organizationId: actor.organizationId,
          channelId: ch.id,
          memberId: mid,
          canWrite: true,
        });
      }

      await db.insert(messages).values({
        organizationId: actor.organizationId,
        channelId: ch.id,
        senderMemberId: actor.effectiveMemberId,
        senderName: actor.effectiveName,
        senderRoleLabel: `${actor.effectiveJobRoleName} · ${actor.effectiveDepartment}`,
        content: `Ruang koordinasi proyek ${code} (${created.name}) telah dibuka. Silakan berkoordinasi sesuai pembagian bidang dan wewenang pada panel samping.`,
      });
    }

    await logActivity({
      organizationId: actor.organizationId,
      projectId: created.id,
      eventType: 'project_created',
      title: `Proyek baru ${code}: ${created.name}`,
      summary: created.summary,
      actorName: actor.effectiveName,
      sourceType: 'project',
      sourceId: created.id,
      sourceLabel: code,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Proyek',
      action: 'Pembuatan Proyek & Kanal Koordinasi',
      actor,
      targetType: 'Proyek',
      targetLabel: `${code} · ${created.name}`,
      detail: `Proyek dibuat dengan status ${status} dan ${memberIdsToInclude.size} anggota terotorisasi.`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'project:updated',
      payload: { projectId: created.id, channelId: createdChannelId },
    });

    res.status(201).json({ project: created, channelId: createdChannelId });
  } catch (error) {
    sendServerError(res, 'POST /projects', error);
  }
});

apiRouter.post('/projects/:id/transition', requireAuth, requirePermission('projects:write'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const projectId = Number(req.params['id']);
    if (!Number.isInteger(projectId)) {
      res.status(400).json({ error: 'ID proyek tidak valid.' });
      return;
    }

    const { toStatus, reason, blockerNote, outcomeSummary } = req.body as {
      toStatus?: ProjectStatus;
      reason?: string;
      blockerNote?: string;
      outcomeSummary?: string;
    };

    if (!toStatus || !ALL_PROJECT_STATUSES.includes(toStatus)) {
      res.status(400).json({ error: 'Status tujuan proyek tidak valid.' });
      return;
    }
    if (!reason?.trim()) {
      res.status(400).json({ error: 'Alasan perubahan status proyek wajib diisi.' });
      return;
    }
    if (toStatus === 'Terhambat' && !blockerNote?.trim()) {
      res.status(400).json({ error: 'Status Terhambat mewajibkan keterangan hambatan yang jelas.' });
      return;
    }
    if (toStatus === 'Selesai' && !outcomeSummary?.trim()) {
      res.status(400).json({ error: 'Status Selesai mewajibkan ringkasan hasil akhir.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.organizationId, actor.organizationId)));
    if (!existing) {
      res.status(404).json({ error: 'Proyek tidak ditemukan.' });
      return;
    }

    const permitted = await getPermittedProjectIds(actor);
    if (permitted && !permitted.has(projectId)) {
      res.status(403).json({ error: 'Akses ditolak untuk mengubah proyek di luar wewenang Anda.' });
      return;
    }

    const [updated] = await db
      .update(projects)
      .set({
        status: toStatus,
        blockerNote: toStatus === 'Terhambat' ? blockerNote!.trim() : toStatus === 'Berjalan' || toStatus === 'Selesai' ? null : existing.blockerNote,
        outcomeSummary: toStatus === 'Selesai' ? outcomeSummary!.trim() : existing.outcomeSummary,
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId))
      .returning();

    await db.insert(projectTransitions).values({
      organizationId: actor.organizationId,
      projectId,
      fromStatus: existing.status,
      toStatus,
      reason: reason.trim(),
      blockerNote: blockerNote?.trim() || null,
      outcomeSummary: outcomeSummary?.trim() || null,
      actorName: actor.effectiveName,
      actorMemberId: actor.effectiveMemberId,
    });

    // Sync Live Office actor activity
    await db
      .update(memberships)
      .set({
        activeProjectId: projectId,
        officeZone: toStatus === 'Terhambat' ? 'meeting_room' : 'project_zone',
        currentActivity: `Memperbarui status ${existing.code} menjadi ${toStatus}`,
      })
      .where(eq(memberships.id, actor.effectiveMemberId));

    await logActivity({
      organizationId: actor.organizationId,
      projectId,
      eventType: 'project_status',
      title: `Status ${existing.code} berubah: ${existing.status} → ${toStatus}`,
      summary: reason.trim(),
      actorName: actor.effectiveName,
      sourceType: 'project',
      sourceId: projectId,
      sourceLabel: existing.code,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Proyek',
      action: 'Transisi Status Proyek',
      actor,
      targetType: 'Proyek',
      targetLabel: `${existing.code} (${existing.status} → ${toStatus})`,
      detail: reason.trim(),
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'project:updated',
      payload: { projectId, status: toStatus },
    });

    res.json({ project: updated });
  } catch (error) {
    sendServerError(res, 'POST /projects/:id/transition', error);
  }
});

apiRouter.post('/issues', requireAuth, requirePermission('issues:write'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const { projectId, title, description, severity = 'Sedang', assigneeMemberId } = req.body as {
      projectId?: number;
      title?: string;
      description?: string;
      severity?: string;
      assigneeMemberId?: number | null;
    };

    if (!projectId || !title?.trim() || !description?.trim()) {
      res.status(400).json({ error: 'Proyek, judul isu, dan deskripsi wajib diisi.' });
      return;
    }

    const [proj] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, Number(projectId)), eq(projects.organizationId, actor.organizationId)));
    if (!proj) {
      res.status(404).json({ error: 'Proyek terkait tidak ditemukan.' });
      return;
    }

    const permitted = await getPermittedProjectIds(actor);
    if (permitted && !permitted.has(proj.id)) {
      await logAudit({
        organizationId: actor.organizationId,
        category: 'Keamanan',
        action: 'Akses Ditolak — Pembuatan Isu',
        actor,
        targetType: 'Proyek',
        targetLabel: proj.code,
        detail: `Percobaan membuat isu pada proyek ${proj.code} di luar wewenang anggota ditolak.`,
      });
      res.status(403).json({ error: 'Akses ditolak. Anda tidak terdaftar pada proyek terkait.' });
      return;
    }

    const existing = await db
      .select({ id: issues.id })
      .from(issues)
      .where(eq(issues.organizationId, actor.organizationId));
    const code = `ISU-${101 + existing.length}`;

    const [created] = await db
      .insert(issues)
      .values({
        organizationId: actor.organizationId,
        projectId: proj.id,
        code,
        title: title.trim(),
        description: description.trim(),
        severity,
        status: 'Baru',
        assigneeMemberId: assigneeMemberId ? Number(assigneeMemberId) : actor.effectiveMemberId,
        reporterMemberId: actor.effectiveMemberId,
      })
      .returning();

    await logActivity({
      organizationId: actor.organizationId,
      projectId: proj.id,
      eventType: 'issue_created',
      title: `Isu baru ${code} pada ${proj.code}`,
      summary: created.title,
      actorName: actor.effectiveName,
      sourceType: 'issue',
      sourceId: created.id,
      sourceLabel: code,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Isu',
      action: 'Pembuatan Isu Baru',
      actor,
      targetType: 'Isu',
      targetLabel: code,
      detail: `Proyek ${proj.code}: ${created.title}`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'issue:updated',
      payload: { issueId: created.id, projectId: proj.id },
    });

    res.status(201).json({ issue: created });
  } catch (error) {
    sendServerError(res, 'POST /issues', error);
  }
});

apiRouter.post('/issues/:id/transition', requireAuth, requirePermission('issues:write'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const issueId = Number(req.params['id']);
    if (!Number.isInteger(issueId)) {
      res.status(400).json({ error: 'ID isu tidak valid.' });
      return;
    }

    const { toStatus, reason, resolutionSummary, duplicateOfIssueId } = req.body as {
      toStatus?: IssueStatus;
      reason?: string;
      resolutionSummary?: string;
      duplicateOfIssueId?: number | null;
    };

    if (!toStatus || !ALL_ISSUE_STATUSES.includes(toStatus)) {
      res.status(400).json({ error: 'Status tujuan isu tidak valid.' });
      return;
    }
    if (!reason?.trim()) {
      res.status(400).json({ error: 'Alasan perubahan status isu wajib diisi.' });
      return;
    }
    if (toStatus === 'Duplikat' && !duplicateOfIssueId) {
      res.status(400).json({ error: 'Status Duplikat wajib menunjuk ke isu utama.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(issues)
      .where(and(eq(issues.id, issueId), eq(issues.organizationId, actor.organizationId)));
    if (!existing) {
      res.status(404).json({ error: 'Isu tidak ditemukan.' });
      return;
    }

    const permitted = await getPermittedProjectIds(actor);
    if (permitted && !permitted.has(existing.projectId)) {
      await logAudit({
        organizationId: actor.organizationId,
        category: 'Keamanan',
        action: 'Akses Ditolak — Transisi Isu',
        actor,
        targetType: 'Isu',
        targetLabel: existing.code,
        detail: `Percobaan mengubah status isu ${existing.code} pada proyek di luar wewenang ditolak.`,
      });
      res.status(403).json({ error: 'Akses ditolak. Anda tidak memiliki wewenang pada proyek isu ini.' });
      return;
    }

    const [proj] = await db.select().from(projects).where(eq(projects.id, existing.projectId));

    const [updated] = await db
      .update(issues)
      .set({
        status: toStatus,
        resolutionSummary: resolutionSummary?.trim() || existing.resolutionSummary,
        duplicateOfIssueId: toStatus === 'Duplikat' ? Number(duplicateOfIssueId) : null,
        updatedAt: new Date(),
      })
      .where(eq(issues.id, issueId))
      .returning();

    await db.insert(issueTransitions).values({
      organizationId: actor.organizationId,
      issueId,
      fromStatus: existing.status,
      toStatus,
      reason: reason.trim(),
      actorName: actor.effectiveName,
      actorMemberId: actor.effectiveMemberId,
    });

    await logActivity({
      organizationId: actor.organizationId,
      projectId: existing.projectId,
      eventType: 'issue_status',
      title: `Isu ${existing.code} diperbarui: ${existing.status} → ${toStatus}`,
      summary: reason.trim(),
      actorName: actor.effectiveName,
      sourceType: 'issue',
      sourceId: issueId,
      sourceLabel: existing.code,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Isu',
      action: 'Transisi Status Isu',
      actor,
      targetType: 'Isu',
      targetLabel: `${existing.code} (${existing.status} → ${toStatus})`,
      detail: reason.trim(),
    });

    // When resolved/closed, automatically prepare a Learning Draft for Owner review
    let generatedDraftId: number | null = null;
    if (
      (toStatus === 'Terselesaikan' || toStatus === 'Ditutup') &&
      existing.status !== 'Terselesaikan' &&
      existing.status !== 'Ditutup'
    ) {
      const existingDrafts = await db
        .select({ id: knowledgeRecords.id })
        .from(knowledgeRecords)
        .where(
          and(
            eq(knowledgeRecords.organizationId, actor.organizationId),
            eq(knowledgeRecords.sourceIssueId, issueId),
          ),
        );

      if (existingDrafts.length === 0) {
        let draftData = {
          title: `Pembelajaran dari ${existing.code}: ${existing.title}`,
          summary: resolutionSummary?.trim() || reason.trim(),
          problemText: existing.description,
          causeText: 'Penyebab tercatat berdasarkan kronologi penanganan isu pada proyek terkait.',
          stepsText: resolutionSummary?.trim() || reason.trim(),
          resultText: `Isu ${existing.code} berpindah ke status ${toStatus}.`,
          preventionText: 'Lakukan verifikasi prosedur terkait sebelum menerapkan perubahan serupa.',
          proposedRelationType: 'mencegah isu serupa',
        };

        try {
          draftData = await generateLearningDraftFromIssue({
            projectName: proj?.name ?? 'Proyek Office Pusat',
            issueCode: existing.code,
            issueTitle: existing.title,
            issueDescription: existing.description,
            resolutionReason: reason.trim(),
            resolutionSummary: resolutionSummary?.trim() || reason.trim(),
          });
        } catch (aiErr) {
          console.error('Gemini learning draft fallback used:', aiErr);
        }

        const totalK = await db
          .select({ id: knowledgeRecords.id })
          .from(knowledgeRecords)
          .where(eq(knowledgeRecords.organizationId, actor.organizationId));
        const kCode = `LRN-DRAFT-${String(totalK.length + 1).padStart(2, '0')}`;

        const [kRecord] = await db
          .insert(knowledgeRecords)
          .values({
            organizationId: actor.organizationId,
            code: kCode,
            nodeType: 'learning',
            title: draftData.title,
            summary: draftData.summary,
            problemText: draftData.problemText,
            causeText: draftData.causeText,
            stepsText: draftData.stepsText,
            resultText: draftData.resultText,
            preventionText: draftData.preventionText,
            ownerMemberId: actor.effectiveMemberId,
            accessScope: 'office_pusat',
            projectId: existing.projectId,
            sourceIssueId: existing.id,
            verificationStatus: 'draft',
            versionNumber: 1,
          })
          .returning();

        generatedDraftId = kRecord.id;

        await db.insert(knowledgeSources).values({
          organizationId: actor.organizationId,
          knowledgeId: kRecord.id,
          sourceType: 'issue',
          sourceRefId: existing.id,
          sourceTitle: `${existing.code}: ${existing.title}`,
          sourceDetail: `Penyelesaian oleh ${actor.effectiveName}: ${resolutionSummary?.trim() || reason.trim()}`,
        });

        await db.insert(knowledgeRelations).values({
          organizationId: actor.organizationId,
          fromType: 'knowledge',
          fromId: kRecord.id,
          fromLabel: kRecord.title,
          relationType: draftData.proposedRelationType,
          toType: 'member',
          toId: actor.effectiveMemberId,
          toLabel: actor.effectiveName,
          sourceTitle: `Draf otomatis dari penyelesaian ${existing.code}`,
          sourceRef: existing.code,
          createdByName: 'Agen Proyek (Usulan AI)',
          verificationStatus: 'ai_proposed',
          accessScope: 'office_pusat',
        });

        await logActivity({
          organizationId: actor.organizationId,
          projectId: existing.projectId,
          eventType: 'knowledge_draft',
          title: `Draf pembelajaran ${kCode} siap ditinjau Owner`,
          summary: draftData.title,
          actorName: 'Sistem Office AI',
          sourceType: 'knowledge',
          sourceId: kRecord.id,
          sourceLabel: kCode,
        });

        broadcastToOrganization(actor.organizationId, {
          type: 'knowledge:updated',
          payload: { knowledgeId: kRecord.id },
        });
      }
    }

    broadcastToOrganization(actor.organizationId, {
      type: 'issue:updated',
      payload: { issueId, status: toStatus, generatedDraftId },
    });

    res.json({ issue: updated, generatedDraftId });
  } catch (error) {
    sendServerError(res, 'POST /issues/:id/transition', error);
  }
});

// ============================================================================
// 5. DOCUMENTS
// ============================================================================
apiRouter.post('/documents', requireAuth, requirePermission('documents:write'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const { title, category, summary, contentText, accessLevel = 'office_pusat', projectId } =
      req.body as {
        title?: string;
        category?: string;
        summary?: string;
        contentText?: string;
        accessLevel?: string;
        projectId?: number | null;
      };

    if (!title?.trim() || !summary?.trim() || !contentText?.trim()) {
      res.status(400).json({ error: 'Judul, ringkasan, dan isi dokumen wajib diisi.' });
      return;
    }

    const allowedAccessLevels = new Set(['office_pusat', 'department', 'project_members', 'owner_only']);
    if (!allowedAccessLevels.has(accessLevel)) {
      res.status(400).json({ error: 'Level akses dokumen tidak valid.' });
      return;
    }
    if (accessLevel === 'owner_only' && !actor.effectiveIsOwner) {
      await logAudit({
        organizationId: actor.organizationId,
        category: 'Keamanan',
        action: 'Akses Ditolak — Dokumen Owner-Only',
        actor,
        targetType: 'Dokumen',
        targetLabel: title.trim().slice(0, 60),
        detail: 'Non-Owner mencoba membuat dokumen dengan klasifikasi owner_only.',
      });
      res.status(403).json({ error: 'Hanya Owner yang dapat membuat dokumen dengan akses owner_only.' });
      return;
    }

    const parsedProjectId = projectId ? Number(projectId) : null;
    if (parsedProjectId !== null) {
      if (!Number.isInteger(parsedProjectId) || parsedProjectId <= 0) {
        res.status(400).json({ error: 'ID proyek dokumen tidak valid.' });
        return;
      }
      const [targetProj] = await db
        .select({ id: projects.id, code: projects.code })
        .from(projects)
        .where(and(eq(projects.id, parsedProjectId), eq(projects.organizationId, actor.organizationId)));
      if (!targetProj) {
        res.status(404).json({ error: 'Proyek tujuan dokumen tidak ditemukan.' });
        return;
      }
      const permitted = await getPermittedProjectIds(actor);
      if (permitted && !permitted.has(targetProj.id)) {
        await logAudit({
          organizationId: actor.organizationId,
          category: 'Keamanan',
          action: 'Akses Ditolak — Unggah Dokumen Proyek',
          actor,
          targetType: 'Proyek',
          targetLabel: targetProj.code,
          detail: `Percobaan mengunggah dokumen ke proyek ${targetProj.code} di luar wewenang ditolak.`,
        });
        res.status(403).json({ error: 'Akses ditolak. Anda tidak memiliki wewenang pada proyek tersebut.' });
        return;
      }
    }

    const existing = await db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.organizationId, actor.organizationId));
    const code = `DOK-${String(existing.length + 1).padStart(3, '0')}`;

    const [created] = await db
      .insert(documents)
      .values({
        organizationId: actor.organizationId,
        officeId: actor.officeId,
        projectId: parsedProjectId,
        code,
        title: title.trim(),
        category: category?.trim() || actor.effectiveDepartment,
        summary: summary.trim(),
        contentText: contentText.trim(),
        ownerMemberId: actor.effectiveMemberId,
        accessLevel,
        allowedDepartmentsJson: JSON.stringify(['Eksekutif', actor.effectiveDepartment]),
        versionLabel: 'v1.0',
      })
      .returning();

    await logActivity({
      organizationId: actor.organizationId,
      projectId: created.projectId,
      eventType: 'document_created',
      title: `Dokumen baru ${code}: ${created.title}`,
      summary: created.summary,
      actorName: actor.effectiveName,
      sourceType: 'document',
      sourceId: created.id,
      sourceLabel: code,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Dokumen',
      action: 'Pembuatan Dokumen',
      actor,
      targetType: 'Dokumen',
      targetLabel: code,
      detail: `Dokumen ${created.title} (${accessLevel}) dibuat.`,
    });

    res.status(201).json({ document: created });
  } catch (error) {
    sendServerError(res, 'POST /documents', error);
  }
});

// ============================================================================
// 6. LIVE CHAT GRUP (Koordinasi Proyek Lintas Bidang + @Agen + Promosi Pesan)
// ============================================================================
apiRouter.get('/chat/channels', requireAuth, requirePermission('chat:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const permittedChannelIds = await getPermittedChannelIds(actor);

    const [allChannels, allChannelMembers, allMembers, allRoles, allProjects, allProjMembers, allIssues, allDocs] =
      await Promise.all([
        db.select().from(channels).where(eq(channels.organizationId, actor.organizationId)),
        db.select().from(channelMembers).where(eq(channelMembers.organizationId, actor.organizationId)),
        db.select().from(memberships).where(eq(memberships.organizationId, actor.organizationId)),
        db.select().from(jobRoles).where(eq(jobRoles.organizationId, actor.organizationId)),
        db.select().from(projects).where(eq(projects.organizationId, actor.organizationId)),
        db.select().from(projectMembers).where(eq(projectMembers.organizationId, actor.organizationId)),
        db.select().from(issues).where(eq(issues.organizationId, actor.organizationId)),
        db.select().from(documents).where(eq(documents.organizationId, actor.organizationId)),
      ]);

    const visibleChannels = allChannels.filter(
      (c) => !permittedChannelIds || permittedChannelIds.has(c.id),
    );
    const memberMap = new Map(allMembers.map((m) => [m.id, m]));
    const roleMap = new Map(allRoles.map((r) => [r.id, r]));
    const projectMap = new Map(allProjects.map((p) => [p.id, p]));
    const onlineIds = getOnlineMemberIds(actor.organizationId);
    const permittedProjectIds = await getPermittedProjectIds(actor);

    res.json({
      onlineMemberIds: onlineIds,
      channels: visibleChannels.map((c) => {
        const memLinks = allChannelMembers.filter((cm) => cm.channelId === c.id);
        const proj = c.projectId ? projectMap.get(c.projectId) : null;
        const projTeam = proj
          ? allProjMembers
              .filter((pm) => pm.projectId === proj.id)
              .map((pm) => {
                const m = memberMap.get(pm.memberId);
                const r = m ? roleMap.get(m.jobRoleId) : undefined;
                return {
                  memberId: pm.memberId,
                  fullName: m?.fullName ?? 'Anggota',
                  jobRoleName: r?.name ?? 'Karyawan',
                  department: r?.department ?? 'Office Pusat',
                  accentColor: r?.accentColor ?? '#14B8A6',
                  domainRole: pm.domainRole,
                  authorityScope: pm.authorityScope,
                };
              })
          : [];
        const projIssues = proj
          ? allIssues
              .filter((i) => i.projectId === proj.id && OPEN_ISSUE_STATUSES.includes(i.status as IssueStatus))
              .map((i) => ({ id: i.id, code: i.code, title: i.title, status: i.status, severity: i.severity }))
          : [];
        const projDocs = proj
          ? allDocs
              .filter((d) => d.projectId === proj.id && canReadDocument(actor, d, permittedProjectIds))
              .map((d) => ({ id: d.id, code: d.code, title: d.title, versionLabel: d.versionLabel }))
          : [];

        return {
          ...c,
          memberCount: memLinks.length,
          members: memLinks.map((cm) => {
            const m = memberMap.get(cm.memberId);
            const r = m ? roleMap.get(m.jobRoleId) : undefined;
            return {
              memberId: cm.memberId,
              fullName: m?.fullName ?? 'Anggota',
              jobRoleName: r?.name ?? 'Karyawan',
              department: r?.department ?? 'Office Pusat',
              accentColor: r?.accentColor ?? '#14B8A6',
              isOwner: m?.isOwner ?? false,
            };
          }),
          projectContext: proj
            ? {
                id: proj.id,
                code: proj.code,
                name: proj.name,
                status: proj.status,
                summary: proj.summary,
                blockerNote: proj.blockerNote,
                targetDate: proj.targetDate,
                team: projTeam,
                openIssues: projIssues,
                documents: projDocs,
              }
            : null,
          createdAt: c.createdAt.toISOString(),
        };
      }),
    });
  } catch (error) {
    sendServerError(res, 'GET /chat/channels', error);
  }
});

apiRouter.get('/chat/channels/:id/messages', requireAuth, requirePermission('chat:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const channelId = Number(req.params['id']);
    if (!Number.isInteger(channelId)) {
      res.status(400).json({ error: 'ID kanal tidak valid.' });
      return;
    }

    const permitted = await getPermittedChannelIds(actor);
    if (permitted && !permitted.has(channelId)) {
      res.status(403).json({
        error: 'Akses ditolak. Anda tidak terdaftar sebagai anggota pada kanal ini.',
        code: 'CHANNEL_ACCESS_DENIED',
      });
      return;
    }

    const rows = await db
      .select()
      .from(messages)
      .where(and(eq(messages.organizationId, actor.organizationId), eq(messages.channelId, channelId)))
      .orderBy(messages.createdAt);

    res.json({
      messages: rows.map((m) => ({
        ...m,
        citations: parseJsonSafe<CitationItem[]>(m.citationsJson, []),
        createdAt: m.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    sendServerError(res, 'GET /chat/channels/:id/messages', error);
  }
});

apiRouter.post('/chat/channels/:id/messages', requireAuth, requirePermission('chat:write'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const channelId = Number(req.params['id']);
    if (!Number.isInteger(channelId)) {
      res.status(400).json({ error: 'ID kanal tidak valid.' });
      return;
    }

    const channelAccess = await getChannelAccess(actor, channelId);
    if (!channelAccess.isMember) {
      await logAudit({
        organizationId: actor.organizationId,
        category: 'Keamanan',
        action: 'Akses Ditolak — Tulis Kanal Chat',
        actor,
        targetType: 'Channel',
        targetLabel: `Channel #${channelId}`,
        detail: 'Non-anggota mencoba mengirim pesan ke kanal.',
      });
      res.status(403).json({
        error: 'Akses ditolak. Anda tidak terdaftar sebagai anggota pada kanal ini.',
        code: 'CHANNEL_ACCESS_DENIED',
      });
      return;
    }
    if (!channelAccess.canWrite) {
      await logAudit({
        organizationId: actor.organizationId,
        category: 'Keamanan',
        action: 'Akses Ditolak — Kanal Hanya Baca',
        actor,
        targetType: 'Channel',
        targetLabel: `Channel #${channelId}`,
        detail: 'Anggota dengan canWrite=false mencoba mengirim pesan ke kanal.',
      });
      res.status(403).json({
        error: 'Akses ditolak. Anda hanya memiliki izin baca pada kanal ini.',
        code: 'CHANNEL_WRITE_DENIED',
      });
      return;
    }

    const { content, replyToMessageId, isPrivate = false, isSensitive = false } = req.body as {
      content?: string;
      replyToMessageId?: number | null;
      isPrivate?: boolean;
      isSensitive?: boolean;
    };

    if (!content?.trim()) {
      res.status(400).json({ error: 'Isi pesan tidak boleh kosong.' });
      return;
    }

    const [channel] = await db
      .select()
      .from(channels)
      .where(and(eq(channels.id, channelId), eq(channels.organizationId, actor.organizationId)));
    if (!channel) {
      res.status(404).json({ error: 'Kanal tidak ditemukan.' });
      return;
    }

    let safeReplyId: number | null = null;
    if (replyToMessageId !== undefined && replyToMessageId !== null) {
      const parsedReply = Number(replyToMessageId);
      if (!Number.isInteger(parsedReply) || parsedReply <= 0) {
        res.status(400).json({ error: 'ID pesan balasan tidak valid.' });
        return;
      }
      const [replyTarget] = await db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.id, parsedReply),
            eq(messages.channelId, channelId),
            eq(messages.organizationId, actor.organizationId),
          ),
        );
      if (!replyTarget) {
        res.status(404).json({ error: 'Pesan balasan tidak ditemukan pada kanal ini.' });
        return;
      }
      safeReplyId = replyTarget.id;
    }

    const [created] = await db
      .insert(messages)
      .values({
        organizationId: actor.organizationId,
        channelId,
        senderMemberId: actor.effectiveMemberId,
        senderName: actor.effectiveName,
        senderRoleLabel: `${actor.effectiveJobRoleName} · ${actor.effectiveDepartment}`,
        content: content.trim(),
        replyToMessageId: safeReplyId,
        isPrivate: Boolean(isPrivate) || channel.isPrivate,
        isSensitive: Boolean(isSensitive),
      })
      .returning();

    // Update sender presence/zone in Live 2D/3D Office when coordinating in a project channel
    if (channel.projectId) {
      await db
        .update(memberships)
        .set({
          officeZone: 'meeting_room',
          activeProjectId: channel.projectId,
          currentActivity: `Berdiskusi di ${channel.name}`,
        })
        .where(eq(memberships.id, actor.effectiveMemberId));
    }

    const chMembers = await db
      .select({ memberId: channelMembers.memberId })
      .from(channelMembers)
      .where(eq(channelMembers.channelId, channelId));
    const allowedMemberIds = new Set(chMembers.map((cm) => cm.memberId));

    const formatted = {
      ...created,
      citations: [] as CitationItem[],
      createdAt: created.createdAt.toISOString(),
    };

    broadcastToOrganization(
      actor.organizationId,
      {
        type: 'message:created',
        payload: { channelId, message: formatted },
      },
      (targetActor) => targetActor.effectiveIsOwner || allowedMemberIds.has(targetActor.effectiveMemberId),
    );

    // Optional @Agen mention trigger inside Chat Grup (strictly permission checked!)
    let agentMessage: typeof formatted | null = null;
    const lower = content.toLowerCase();
    const mentionedCode = lower.includes('@agen-hr')
      ? 'AGT-HR'
      : lower.includes('@agen-proyek')
        ? 'AGT-PRJ'
        : lower.includes('@agen-admin')
          ? 'AGT-ADM'
          : null;

    if (mentionedCode && !isSensitive && !isPrivate) {
      const permRequired: PermissionKey =
        mentionedCode === 'AGT-HR'
          ? 'agents:invoke_hr'
          : mentionedCode === 'AGT-PRJ'
            ? 'agents:invoke_project'
            : 'agents:invoke_admin';

      if (hasPermission(actor, permRequired)) {
        const [agent] = await db
          .select()
          .from(agentProfiles)
          .where(and(eq(agentProfiles.organizationId, actor.organizationId), eq(agentProfiles.code, mentionedCode)));
        if (agent && agent.status === 'Aktif') {
          try {
            const contextItems = await buildScopedAgentContext(actor, agent);
            const aiResult = await runSpecialistAgent({
              agentName: agent.name,
              roleTitle: agent.roleTitle,
              skills: safeJsonArray(agent.skillsJson),
              dataPermissions: safeJsonArray(agent.dataPermissionsJson),
              actionPermissions: safeJsonArray(agent.actionPermissionsJson),
              requiresOwnerApprovalFor: safeJsonArray(agent.requiresOwnerApprovalForJson),
              callerName: actor.effectiveName,
              callerRole: actor.effectiveJobRoleName,
              prompt: content.trim(),
              contextItems,
            });

            const citedSources: CitationItem[] = contextItems
              .filter((item) => aiResult.citedSourceIds.includes(item.sourceId))
              .map((item) => ({
                sourceType: item.sourceType,
                sourceId: item.sourceId,
                title: item.title,
                code: item.code,
              }));

            const [runRow] = await db
              .insert(agentRuns)
              .values({
                organizationId: actor.organizationId,
                agentId: agent.id,
                callerMemberId: actor.effectiveMemberId,
                callerName: actor.effectiveName,
                prompt: content.trim(),
                responseText: aiResult.answer,
                sourcesJson: JSON.stringify(citedSources),
                status: aiResult.requiresApproval ? 'Menunggu Persetujuan' : 'Selesai',
                channelId,
              })
              .returning();

            if (aiResult.requiresApproval) {
              await db.insert(agentApprovals).values({
                organizationId: actor.organizationId,
                agentId: agent.id,
                agentRunId: runRow.id,
                title: aiResult.proposedActionTitle || `Tindakan ${agent.name} dari ${channel.name}`,
                actionType: 'Permintaan Tindakan Agen via Chat',
                summary: aiResult.proposedActionSummary || aiResult.answer,
                requestedByName: actor.effectiveName,
                status: 'Menunggu',
              });
            }

            const [aiMsgRow] = await db
              .insert(messages)
              .values({
                organizationId: actor.organizationId,
                channelId,
                senderAgentId: agent.id,
                senderName: agent.name,
                senderRoleLabel: `Agen AI Spesialis · ${agent.code}`,
                content: aiResult.requiresApproval
                  ? `${aiResult.answer}\n\nCatatan tata kelola: Usulan tindakan berdampak telah dicatat ke antrean Persetujuan Owner.`
                  : aiResult.answer,
                replyToMessageId: created.id,
                citationsJson: JSON.stringify(citedSources),
              })
              .returning();

            agentMessage = {
              ...aiMsgRow,
              citations: citedSources,
              createdAt: aiMsgRow.createdAt.toISOString(),
            };

            broadcastToOrganization(
              actor.organizationId,
              {
                type: 'message:created',
                payload: { channelId, message: agentMessage },
              },
              (targetActor) => targetActor.effectiveIsOwner || allowedMemberIds.has(targetActor.effectiveMemberId),
            );
          } catch (agentErr) {
            console.error('Inline @Agen reply failed:', agentErr);
          }
        }
      }
    }

    res.status(201).json({ message: formatted, agentMessage });
  } catch (error) {
    sendServerError(res, 'POST /chat/channels/:id/messages', error);
  }
});

// Promote a work message to a Project Issue or Knowledge Review Draft (Recommendation #2!)
apiRouter.post('/chat/messages/:id/promote', requireAuth, requirePermission('chat:write'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const messageId = Number(req.params['id']);
    const { targetType, title } = req.body as { targetType?: 'issue' | 'knowledge'; title?: string };

    if (!Number.isInteger(messageId) || (targetType !== 'issue' && targetType !== 'knowledge')) {
      res.status(400).json({ error: 'Parameter promosi pesan tidak valid.' });
      return;
    }

    const [msg] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.organizationId, actor.organizationId)));
    if (!msg) {
      res.status(404).json({ error: 'Pesan tidak ditemukan.' });
      return;
    }
    if (msg.isPrivate || msg.isSensitive) {
      res.status(403).json({
        error: 'Pesan berlabel pribadi atau sensitif tidak boleh dipromosikan ke isu bersama atau Neural Network.',
      });
      return;
    }

    const [ch] = await db
      .select()
      .from(channels)
      .where(and(eq(channels.id, msg.channelId), eq(channels.organizationId, actor.organizationId)));
    if (!ch) {
      res.status(404).json({ error: 'Kanal pesan tidak ditemukan.' });
      return;
    }

    const channelAccess = await getChannelAccess(actor, ch.id);
    if (!channelAccess.isMember || !channelAccess.canWrite) {
      await logAudit({
        organizationId: actor.organizationId,
        category: 'Keamanan',
        action: 'Akses Ditolak — Promosi Pesan Chat',
        actor,
        targetType: 'Message',
        targetLabel: `MSG-${msg.id}`,
        detail: `Pengguna tanpa izin tulis pada kanal ${ch.name} mencoba mempromosikan pesan.`,
      });
      res.status(403).json({ error: 'Akses ditolak. Anda tidak memiliki izin mempromosikan pesan dari kanal ini.' });
      return;
    }

    if (ch.isPrivate) {
      res.status(403).json({
        error: 'Pesan dari kanal privat tidak boleh dipromosikan ke isu bersama atau Neural Network.',
      });
      return;
    }

    const permittedProjects = await getPermittedProjectIds(actor);

    if (targetType === 'issue') {
      if (!hasPermission(actor, 'issues:write')) {
        await logAudit({
          organizationId: actor.organizationId,
          category: 'Keamanan',
          action: 'Akses Ditolak — Promosi ke Isu',
          actor,
          targetType: 'Message',
          targetLabel: `MSG-${msg.id}`,
          detail: 'Percobaan mempromosikan pesan ke isu tanpa izin issues:write ditolak.',
        });
        res.status(403).json({ error: 'Akses ditolak. Mempromosikan pesan ke isu memerlukan izin issues:write.' });
        return;
      }
      if (!ch.projectId) {
        res.status(400).json({ error: 'Promosi ke isu hanya berlaku pada kanal yang terhubung ke proyek.' });
        return;
      }
      if (permittedProjects && !permittedProjects.has(ch.projectId)) {
        res.status(403).json({ error: 'Akses ditolak. Anda tidak memiliki wewenang pada proyek kanal ini.' });
        return;
      }
      const existing = await db
        .select({ id: issues.id })
        .from(issues)
        .where(eq(issues.organizationId, actor.organizationId));
      const code = `ISU-${101 + existing.length}`;
      const [createdIssue] = await db
        .insert(issues)
        .values({
          organizationId: actor.organizationId,
          projectId: ch.projectId,
          code,
          title: title?.trim() || msg.content.slice(0, 90),
          description: `Dipromosikan dari pesan ${msg.senderName} di ${ch.name}:\n\n"${msg.content}"`,
          severity: 'Sedang',
          status: 'Baru',
          reporterMemberId: actor.effectiveMemberId,
          assigneeMemberId: actor.effectiveMemberId,
        })
        .returning();

      await db.update(messages).set({ promotedIssueId: createdIssue.id }).where(eq(messages.id, msg.id));

      await logActivity({
        organizationId: actor.organizationId,
        projectId: ch.projectId,
        eventType: 'issue_created',
        title: `Pesan chat dipromosikan menjadi isu ${code}`,
        summary: createdIssue.title,
        actorName: actor.effectiveName,
        sourceType: 'issue',
        sourceId: createdIssue.id,
        sourceLabel: code,
      });

      await logAudit({
        organizationId: actor.organizationId,
        category: 'Isu',
        action: 'Promosi Pesan Chat ke Isu',
        actor,
        targetType: 'Isu',
        targetLabel: code,
        detail: `Dari pesan #${msg.id} di ${ch.name}.`,
      });

      broadcastToOrganization(actor.organizationId, {
        type: 'issue:updated',
        payload: { issueId: createdIssue.id, projectId: ch.projectId },
      });

      res.status(201).json({ promotedType: 'issue', issue: createdIssue });
      return;
    }

    if (!hasPermission(actor, 'neural:read')) {
      res.status(403).json({ error: 'Akses ditolak. Promosi ke pengetahuan memerlukan akses Neural Network.' });
      return;
    }
    if (ch.projectId && permittedProjects && !permittedProjects.has(ch.projectId)) {
      res.status(403).json({ error: 'Akses ditolak. Anda tidak memiliki wewenang pada proyek kanal ini.' });
      return;
    }

    // targetType === 'knowledge' -> create Knowledge Draft for Owner review
    const existingK = await db
      .select({ id: knowledgeRecords.id })
      .from(knowledgeRecords)
      .where(eq(knowledgeRecords.organizationId, actor.organizationId));
    const kCode = `DEC-DRAFT-${String(existingK.length + 1).padStart(2, '0')}`;

    const [createdK] = await db
      .insert(knowledgeRecords)
      .values({
        organizationId: actor.organizationId,
        code: kCode,
        nodeType: 'decision',
        title: title?.trim() || `Usulan Keputusan dari ${ch.name}`,
        summary: msg.content,
        ownerMemberId: actor.effectiveMemberId,
        accessScope: ch.projectId ? 'project_scoped' : 'office_pusat',
        projectId: ch.projectId,
        verificationStatus: 'draft',
        versionNumber: 1,
      })
      .returning();

    await db.insert(knowledgeSources).values({
      organizationId: actor.organizationId,
      knowledgeId: createdK.id,
      sourceType: 'message',
      sourceRefId: msg.id,
      sourceTitle: `Diskusi ${ch.name} oleh ${msg.senderName}`,
      sourceDetail: msg.content.slice(0, 180),
    });

    await db.update(messages).set({ promotedKnowledgeId: createdK.id }).where(eq(messages.id, msg.id));

    await logActivity({
      organizationId: actor.organizationId,
      projectId: ch.projectId,
      eventType: 'knowledge_draft',
      title: `Usulan keputusan ${kCode} diajukan ke Tinjauan Owner`,
      summary: createdK.title,
      actorName: actor.effectiveName,
      sourceType: 'knowledge',
      sourceId: createdK.id,
      sourceLabel: kCode,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Pengetahuan',
      action: 'Promosi Pesan Chat ke Draf Pengetahuan',
      actor,
      targetType: 'KnowledgeRecord',
      targetLabel: kCode,
      detail: `Dari pesan #${msg.id} di ${ch.name}.`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'knowledge:updated',
      payload: { knowledgeId: createdK.id },
    });

    res.status(201).json({ promotedType: 'knowledge', knowledge: createdK });
  } catch (error) {
    sendServerError(res, 'POST /chat/messages/:id/promote', error);
  }
});

// ============================================================================
// 7. SPECIALIST AI AGENTS, PACKETS & APPROVALS
// ============================================================================
async function buildScopedAgentContext(
  actor: EffectiveActorContext,
  agent: typeof agentProfiles.$inferSelect,
): Promise<AgentContextItem[]> {
  const permittedProjectIds = await getPermittedProjectIds(actor);
  const [docs, projs, iss, knows] = await Promise.all([
    db.select().from(documents).where(eq(documents.organizationId, actor.organizationId)),
    db.select().from(projects).where(eq(projects.organizationId, actor.organizationId)),
    db.select().from(issues).where(eq(issues.organizationId, actor.organizationId)),
    db
      .select()
      .from(knowledgeRecords)
      .where(
        and(
          eq(knowledgeRecords.organizationId, actor.organizationId),
          eq(knowledgeRecords.verificationStatus, 'verified'),
        ),
      ),
  ]);

  const items: AgentContextItem[] = [];

  for (const d of docs) {
    if (!canReadDocument(actor, d, permittedProjectIds)) continue;
    // Also enforce agent domain permission (skills != data permissions)
    if (agent.code === 'AGT-HR' && !d.category.toLowerCase().includes('hr')) continue;
    if (agent.code === 'AGT-PRJ' && d.category.toLowerCase().includes('sensitif')) continue;
    if (agent.code === 'AGT-ADM' && d.category.toLowerCase().includes('sensitif')) continue;
    items.push({
      sourceType: 'document',
      sourceId: d.id,
      code: d.code,
      title: d.title,
      content: `${d.summary}\n${d.contentText}`,
    });
  }

  if (agent.code === 'AGT-PRJ' || agent.code === 'AGT-ADM') {
    for (const p of projs) {
      if (permittedProjectIds && !permittedProjectIds.has(p.id)) continue;
      items.push({
        sourceType: 'project',
        sourceId: p.id,
        code: p.code,
        title: `${p.name} (${p.status})`,
        content: `Ringkasan: ${p.summary}${p.blockerNote ? ` | Hambatan: ${p.blockerNote}` : ''}${p.outcomeSummary ? ` | Hasil: ${p.outcomeSummary}` : ''}`,
      });
    }
  }

  if (agent.code === 'AGT-PRJ') {
    for (const i of iss) {
      if (permittedProjectIds && !permittedProjectIds.has(i.projectId)) continue;
      items.push({
        sourceType: 'issue',
        sourceId: i.id,
        code: i.code,
        title: `${i.title} (${i.status} · ${i.severity})`,
        content: `${i.description}${i.resolutionSummary ? ` | Penyelesaian: ${i.resolutionSummary}` : ''}`,
      });
    }
  }

  for (const k of knows) {
    if (!canReadKnowledgeScope(actor, k.accessScope, k.projectId, permittedProjectIds)) continue;
    items.push({
      sourceType: 'knowledge',
      sourceId: k.id,
      code: k.code,
      title: k.title,
      content: `${k.summary}${k.preventionText ? ` | Pencegahan: ${k.preventionText}` : ''}`,
    });
  }

  return items.slice(0, 14);
}

apiRouter.post('/agents/:id/invoke', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const agentId = Number(req.params['id']);
    const { prompt } = req.body as { prompt?: string };

    if (!Number.isInteger(agentId) || !prompt?.trim()) {
      res.status(400).json({ error: 'Agen dan pertanyaan wajib diisi.' });
      return;
    }

    const [agent] = await db
      .select()
      .from(agentProfiles)
      .where(and(eq(agentProfiles.id, agentId), eq(agentProfiles.organizationId, actor.organizationId)));
    if (!agent) {
      res.status(404).json({ error: 'Agen AI tidak ditemukan.' });
      return;
    }

    const isOwnDedicatedAgent =
      agent.assignedMemberId !== null && agent.assignedMemberId === actor.effectiveMemberId;
    const requiredPerm: PermissionKey =
      agent.code === 'AGT-HR'
        ? 'agents:invoke_hr'
        : agent.code === 'AGT-PRJ'
          ? 'agents:invoke_project'
          : 'agents:invoke_admin';

    if (!actor.effectiveIsOwner && !isOwnDedicatedAgent && !hasPermission(actor, requiredPerm)) {
      res.status(403).json({
        error: `Akses ditolak. Peran aktif Anda tidak memiliki izin memanggil ${agent.name}.`,
        code: 'AGENT_ACCESS_DENIED',
      });
      return;
    }

    const contextItems = await buildScopedAgentContext(actor, agent);
    const aiResult = await runSpecialistAgent({
      agentName: agent.name,
      roleTitle: agent.roleTitle,
      skills: safeJsonArray(agent.skillsJson),
      dataPermissions: safeJsonArray(agent.dataPermissionsJson),
      actionPermissions: safeJsonArray(agent.actionPermissionsJson),
      requiresOwnerApprovalFor: safeJsonArray(agent.requiresOwnerApprovalForJson),
      callerName: actor.effectiveName,
      callerRole: actor.effectiveJobRoleName,
      prompt: prompt.trim(),
      contextItems,
    });

    const citedSources: CitationItem[] = contextItems
      .filter((item) => aiResult.citedSourceIds.includes(item.sourceId))
      .map((item) => ({
        sourceType: item.sourceType,
        sourceId: item.sourceId,
        title: item.title,
        code: item.code,
      }));

    const [runRow] = await db
      .insert(agentRuns)
      .values({
        organizationId: actor.organizationId,
        agentId: agent.id,
        callerMemberId: actor.effectiveMemberId,
        callerName: actor.effectiveName,
        prompt: prompt.trim(),
        responseText: aiResult.answer,
        sourcesJson: JSON.stringify(citedSources),
        status: aiResult.requiresApproval ? 'Menunggu Persetujuan' : 'Selesai',
      })
      .returning();

    let approvalRow = null;
    if (aiResult.requiresApproval) {
      const [ap] = await db
        .insert(agentApprovals)
        .values({
          organizationId: actor.organizationId,
          agentId: agent.id,
          agentRunId: runRow.id,
          title: aiResult.proposedActionTitle || `Usulan Tindakan ${agent.name}`,
          actionType: 'Tindakan Agen Berdampak',
          summary: aiResult.proposedActionSummary || aiResult.answer,
          requestedByName: actor.effectiveName,
          status: 'Menunggu',
        })
        .returning();
      approvalRow = ap;
    }

    await db
      .update(agentProfiles)
      .set({
        currentActivity: `Menjawab permintaan ${actor.effectiveName} dengan ${citedSources.length} sumber`,
      })
      .where(eq(agentProfiles.id, agent.id));

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Agen AI',
      action: `Pemanggilan ${agent.name}`,
      actor,
      targetType: 'AgentProfile',
      targetLabel: agent.code,
      detail: `Menggunakan ${citedSources.length} sumber berizin.${aiResult.requiresApproval ? ' Menunggu persetujuan Owner.' : ''}`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'agent:updated',
      payload: { agentId: agent.id, runId: runRow.id },
    });

    res.json({
      run: {
        ...runRow,
        agentName: agent.name,
        sources: citedSources,
        createdAt: runRow.createdAt.toISOString(),
      },
      approval: approvalRow,
    });
  } catch (error) {
    console.error('Agent invoke error:', error);
    const msg = error instanceof Error ? error.message : 'Gagal menghubungi layanan Agen AI.';
    res.status(502).json({ error: msg });
  }
});

// Structured Inter-Agent Packet (no raw chat history sharing!)
apiRouter.post('/agents/packets', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const { fromAgentId, toAgentId, purpose, summary, requestDetail, permissionScope, sourceTitle } =
      req.body as {
        fromAgentId?: number;
        toAgentId?: number;
        purpose?: string;
        summary?: string;
        requestDetail?: string;
        permissionScope?: string;
        sourceTitle?: string;
      };

    if (!fromAgentId || !toAgentId || fromAgentId === toAgentId || !purpose?.trim() || !summary?.trim() || !requestDetail?.trim()) {
      res.status(400).json({ error: 'Agen pengirim/penerima (berbeda), tujuan, ringkasan, dan permintaan wajib diisi.' });
      return;
    }

    const agentsFound = await db
      .select()
      .from(agentProfiles)
      .where(
        and(
          eq(agentProfiles.organizationId, actor.organizationId),
          inArray(agentProfiles.id, [Number(fromAgentId), Number(toAgentId)]),
        ),
      );
    if (agentsFound.length !== 2) {
      res.status(404).json({ error: 'Agen pengirim atau penerima tidak ditemukan.' });
      return;
    }

    const fromAgent = agentsFound.find((a) => a.id === Number(fromAgentId))!;
    const toAgent = agentsFound.find((a) => a.id === Number(toAgentId))!;

    if (
      !actor.effectiveIsOwner &&
      !hasPermission(actor, 'agents:approve') &&
      !canActorInvokeAgent(actor, fromAgent)
    ) {
      await logAudit({
        organizationId: actor.organizationId,
        category: 'Keamanan',
        action: 'Akses Ditolak — Pengajuan Paket Agen',
        actor,
        targetType: 'AgentProfile',
        targetLabel: `${fromAgent.code} → ${toAgent.code}`,
        detail: `Pengguna tanpa izin pada agen pengirim ${fromAgent.code} mencoba mengajukan paket lintas agen.`,
      });
      res.status(403).json({
        error: `Akses ditolak. Anda tidak memiliki izin mengajukan paket atas nama ${fromAgent.name}.`,
        code: 'AGENT_PACKET_DENIED',
      });
      return;
    }

    const sources: CitationItem[] = [
      {
        sourceType: 'document',
        title: sourceTitle?.trim() || 'Referensi Terizin Office Pusat',
      },
    ];

    const [packet] = await db
      .insert(agentPackets)
      .values({
        organizationId: actor.organizationId,
        fromAgentId: fromAgent.id,
        toAgentId: toAgent.id,
        purpose: purpose.trim(),
        summary: summary.trim(),
        requestDetail: requestDetail.trim(),
        sourcesJson: JSON.stringify(sources),
        permissionScope: permissionScope?.trim() || 'Hanya data ringkasan berizin sesuai tugas penerima',
        approvalStatus: 'Menunggu',
      })
      .returning();

    await db.insert(agentApprovals).values({
      organizationId: actor.organizationId,
      agentId: fromAgent.id,
      packetId: packet.id,
      title: `Paket Lintas Agen: ${fromAgent.name} → ${toAgent.name}`,
      actionType: 'Pertukaran Paket Agen',
      summary: `${purpose.trim()} — ${summary.trim()}`,
      requestedByName: actor.effectiveName,
      status: 'Menunggu',
    });

    await logActivity({
      organizationId: actor.organizationId,
      eventType: 'agent_packet',
      title: `Paket terstruktur diajukan: ${fromAgent.name} → ${toAgent.name}`,
      summary: purpose.trim(),
      actorName: actor.effectiveName,
      sourceType: 'agent',
      sourceId: fromAgent.id,
      sourceLabel: `${fromAgent.code} → ${toAgent.code}`,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Kolaborasi Agen',
      action: 'Pengajuan Paket Informasi Terstruktur',
      actor,
      targetType: 'AgentPacket',
      targetLabel: `${fromAgent.code} → ${toAgent.code}`,
      detail: `Tujuan: ${purpose.trim()} | Batas Izin: ${packet.permissionScope}`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'agent:updated',
      payload: { packetId: packet.id },
    });

    res.status(201).json({ packet });
  } catch (error) {
    sendServerError(res, 'POST /agents/packets', error);
  }
});

apiRouter.post('/approvals/:id/decide', requireAuth, requirePermission('agents:approve'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const approvalId = Number(req.params['id']);
    const { decision, note } = req.body as { decision?: 'Disetujui' | 'Ditolak'; note?: string };

    if (!Number.isInteger(approvalId) || (decision !== 'Disetujui' && decision !== 'Ditolak')) {
      res.status(400).json({ error: 'Keputusan persetujuan harus Disetujui atau Ditolak.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(agentApprovals)
      .where(and(eq(agentApprovals.id, approvalId), eq(agentApprovals.organizationId, actor.organizationId)));
    if (!existing) {
      res.status(404).json({ error: 'Permintaan persetujuan tidak ditemukan.' });
      return;
    }

    const now = new Date();
    const [updated] = await db
      .update(agentApprovals)
      .set({
        status: decision,
        decisionNote: note?.trim() || null,
        reviewedByName: actor.effectiveName,
        reviewedAt: now,
      })
      .where(eq(agentApprovals.id, approvalId))
      .returning();

    if (existing.packetId) {
      await db
        .update(agentPackets)
        .set({
          approvalStatus: decision,
          reviewedByName: actor.effectiveName,
          reviewedAt: now,
        })
        .where(eq(agentPackets.id, existing.packetId));
    }

    if (existing.agentRunId) {
      await db
        .update(agentRuns)
        .set({ status: decision === 'Disetujui' ? 'Selesai' : 'Ditolak' })
        .where(eq(agentRuns.id, existing.agentRunId));
    }

    await logActivity({
      organizationId: actor.organizationId,
      eventType: 'approval_decision',
      title: `Persetujuan ${decision}: ${existing.title}`,
      summary: note?.trim() || `Diputuskan oleh ${actor.effectiveName}.`,
      actorName: actor.effectiveName,
      sourceType: 'agent',
      sourceId: existing.agentId,
      sourceLabel: decision,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Persetujuan Owner',
      action: `${decision} Tindakan Agen`,
      actor,
      targetType: 'AgentApproval',
      targetLabel: existing.title,
      detail: note?.trim() || `Status diubah menjadi ${decision}.`,
    });

    await handleApprovalDecisionSideEffect({
      organizationId: actor.organizationId,
      approvalId,
      approved: decision === 'Disetujui',
      reviewerName: actor.effectiveName,
      decisionNote: note?.trim() || null,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'agent:updated',
      payload: { approvalId, status: decision },
    });

    res.json({ approval: updated });
  } catch (error) {
    sendServerError(res, 'POST /approvals/:id/decide', error);
  }
});

// ============================================================================
// 8. NEURAL NETWORK (Graph 3D/2D + Mode Alur + Verify / Correct Version / Revoke)
// ============================================================================
apiRouter.get('/neural-network', requireAuth, requirePermission('neural:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const permittedProjectIds = await getPermittedProjectIds(actor);

    const [allMembers, allRoles, allAgents, allKnowledge, allSources, allVersions, allRelations, allActivities] =
      await Promise.all([
        db.select().from(memberships).where(eq(memberships.organizationId, actor.organizationId)),
        db.select().from(jobRoles).where(eq(jobRoles.organizationId, actor.organizationId)),
        db.select().from(agentProfiles).where(eq(agentProfiles.organizationId, actor.organizationId)),
        db.select().from(knowledgeRecords).where(eq(knowledgeRecords.organizationId, actor.organizationId)),
        db.select().from(knowledgeSources).where(eq(knowledgeSources.organizationId, actor.organizationId)),
        db
          .select()
          .from(knowledgeVersions)
          .where(eq(knowledgeVersions.organizationId, actor.organizationId))
          .orderBy(desc(knowledgeVersions.versionNumber)),
        db.select().from(knowledgeRelations).where(eq(knowledgeRelations.organizationId, actor.organizationId)),
        db
          .select()
          .from(activityEvents)
          .where(eq(activityEvents.organizationId, actor.organizationId))
          .orderBy(desc(activityEvents.createdAt))
          .limit(25),
      ]);

    const roleMap = new Map(allRoles.map((r) => [r.id, r]));
    const memberMap = new Map(allMembers.map((m) => [m.id, m]));
    const ownerMember = allMembers.find((m) => m.isOwner) ?? allMembers[0];

    const nodes: NeuralGraphNode[] = [];

    // Central 3D Mechanical Brain Node: Owner / Pusat Kendali Pengetahuan
    if (ownerMember) {
      nodes.push({
        id: `owner-${ownerMember.id}`,
        entityType: 'owner',
        entityId: ownerMember.id,
        subType: 'Pusat Kendali Pengetahuan',
        label: `Owner · ${ownerMember.fullName}`,
        code: 'CORE-OWNER',
        summary:
          'Pusat kendali tata kelola pengetahuan, otorisasi izin, pengesahan pembelajaran, dan audit organisasi Office AI.',
        ownerName: ownerMember.fullName,
        accessScope: 'office_pusat',
        verificationStatus: 'verified',
        updatedAt: ownerMember.createdAt.toISOString(),
        accentColor: '#14B8A6',
        skills: safeJsonArray(ownerMember.skillsJson),
        sources: [
          {
            id: 0,
            sourceType: 'organization',
            sourceTitle: 'Mandat Tata Kelola Office AI',
            sourceDetail: 'Akses penuh pada data kerja yang dikelola Office AI.',
          },
        ],
        versions: [],
      });
    }

    // Member Ring (Karyawan Office Pusat — hubungan kerja, bukan pemeringkatan!)
    for (const m of allMembers.filter((x) => !x.isOwner)) {
      const role = roleMap.get(m.jobRoleId);
      nodes.push({
        id: `member-${m.id}`,
        entityType: 'member',
        entityId: m.id,
        subType: role?.name ?? 'Karyawan',
        label: m.fullName,
        code: role?.department ?? 'PUSAT',
        summary: `${role?.name ?? 'Karyawan'} (${role?.department ?? 'Office Pusat'}) — ${m.currentActivity}`,
        ownerName: m.fullName,
        accessScope: 'office_pusat',
        verificationStatus: 'verified',
        updatedAt: m.createdAt.toISOString(),
        accentColor: role?.accentColor ?? '#38BDF8',
        skills: safeJsonArray(m.skillsJson),
        sources: [
          {
            id: m.id,
            sourceType: 'membership',
            sourceTitle: `Keanggotaan Office Pusat · ${role?.name ?? 'Karyawan'}`,
            sourceDetail: role?.responsibilities ?? 'Anggota terdaftar Office Pusat.',
          },
        ],
        versions: [],
      });
    }

    // Specialist AI Agents
    for (const a of allAgents) {
      nodes.push({
        id: `agent-${a.id}`,
        entityType: 'agent',
        entityId: a.id,
        subType: a.roleTitle,
        label: a.name,
        code: a.code,
        summary: a.description,
        ownerName: ownerMember?.fullName ?? 'Owner',
        accessScope: safeJsonArray(a.dataPermissionsJson).join(' · ') || 'Terbatas',
        verificationStatus: 'verified',
        updatedAt: a.createdAt.toISOString(),
        accentColor: '#2DD4BF',
        skills: safeJsonArray(a.skillsJson),
        sources: safeJsonArray(a.dataPermissionsJson).map((perm, idx) => ({
          id: idx + 1,
          sourceType: 'permission',
          sourceTitle: 'Izin Data Agen (Ditetapkan Owner)',
          sourceDetail: perm,
        })),
        versions: [],
      });
    }

    // Knowledge Nodes (scoped by caller permission)
    const visibleKnowledgeIds = new Set<number>();
    for (const k of allKnowledge) {
      if (!canReadKnowledgeScope(actor, k.accessScope, k.projectId, permittedProjectIds)) continue;
      if (k.verificationStatus === 'draft' && !actor.effectiveIsOwner && !hasPermission(actor, 'neural:review')) {
        continue;
      }
      visibleKnowledgeIds.add(k.id);
      const nodeSources = allSources
        .filter((s) => s.knowledgeId === k.id)
        .map((s) => ({
          id: s.id,
          sourceType: s.sourceType,
          sourceTitle: s.sourceTitle,
          sourceDetail: s.sourceDetail,
        }));
      const nodeVersions = allVersions
        .filter((v) => v.knowledgeId === k.id)
        .map((v) => ({
          id: v.id,
          versionNumber: v.versionNumber,
          title: v.title,
          summary: v.summary,
          correctionReason: v.correctionReason,
          editorName: v.editorName,
          createdAt: v.createdAt.toISOString(),
        }));

      const colorByType: Record<string, string> = {
        project: '#F59E0B',
        issue: '#F43F5E',
        decision: '#818CF8',
        document: '#38BDF8',
        procedure: '#34D399',
        learning: '#14B8A6',
      };

      nodes.push({
        id: `knowledge-${k.id}`,
        entityType: 'knowledge',
        entityId: k.id,
        subType: k.nodeType,
        label: k.title,
        code: k.code,
        summary: k.summary,
        ownerName: k.ownerMemberId ? memberMap.get(k.ownerMemberId)?.fullName ?? 'Office Pusat' : 'Office Pusat',
        accessScope: k.accessScope,
        verificationStatus: k.verificationStatus,
        versionNumber: k.versionNumber,
        updatedAt: k.updatedAt.toISOString(),
        accentColor: colorByType[k.nodeType] ?? '#14B8A6',
        details: {
          problemText: k.problemText,
          causeText: k.causeText,
          stepsText: k.stepsText,
          resultText: k.resultText,
          preventionText: k.preventionText,
          approvedByName: k.approvedByName,
          approvedAt: k.approvedAt?.toISOString() ?? null,
        },
        sources: nodeSources,
        versions: nodeVersions,
      });
    }

    const nodeIdSet = new Set(nodes.map((n) => n.id));
    const edges: NeuralGraphEdge[] = [];

    for (const rel of allRelations) {
      // Governance rule: relations without explicit source cannot be displayed as official facts
      if (!rel.sourceTitle?.trim() || !rel.sourceRef?.trim()) continue;
      if (!canReadKnowledgeScope(actor, rel.accessScope, null, permittedProjectIds)) continue;

      const fromNodeId = `${rel.fromType}-${rel.fromId}`;
      const toNodeId = `${rel.toType}-${rel.toId}`;
      if (!nodeIdSet.has(fromNodeId) || !nodeIdSet.has(toNodeId)) continue;

      edges.push({
        id: rel.id,
        fromNodeId,
        toNodeId,
        fromLabel: rel.fromLabel,
        toLabel: rel.toLabel,
        relationType: rel.relationType,
        sourceTitle: rel.sourceTitle,
        sourceRef: rel.sourceRef,
        createdByName: rel.createdByName,
        verificationStatus: rel.verificationStatus as 'verified' | 'ai_proposed' | 'revoked',
        accessScope: rel.accessScope,
        revokedReason: rel.revokedReason,
        createdAt: rel.createdAt.toISOString(),
        updatedAt: rel.updatedAt.toISOString(),
      });
    }

    // Mode Alur: Chronological operational flow (Peristiwa -> Isu -> Keputusan -> Draf Pembelajaran -> Pengetahuan Resmi)
    const flowEvents = [
      ...allKnowledge
        .filter((k) => visibleKnowledgeIds.has(k.id))
        .map((k) => ({
          id: `flow-k-${k.id}`,
          stage: (
            k.verificationStatus === 'draft'
              ? 'Draf Pembelajaran'
              : k.nodeType === 'decision'
                ? 'Keputusan'
                : k.nodeType === 'issue'
                  ? 'Isu'
                  : 'Pengetahuan Resmi'
          ) as 'Peristiwa' | 'Isu' | 'Keputusan' | 'Draf Pembelajaran' | 'Pengetahuan Resmi',
          title: `${k.code} · ${k.title}`,
          summary: k.summary,
          actorName: k.approvedByName ?? (k.ownerMemberId ? memberMap.get(k.ownerMemberId)?.fullName ?? 'Office Pusat' : 'Office Pusat'),
          sourceLabel:
            allSources.find((s) => s.knowledgeId === k.id)?.sourceTitle ?? k.code,
          verificationStatus: k.verificationStatus,
          nodeId: `knowledge-${k.id}`,
          createdAt: k.updatedAt.toISOString(),
        })),
      ...allActivities.slice(0, 8).map((a) => ({
        id: `flow-a-${a.id}`,
        stage: 'Peristiwa' as const,
        title: a.title,
        summary: a.summary,
        actorName: a.actorName,
        sourceLabel: a.sourceLabel,
        verificationStatus: 'recorded',
        nodeId: a.sourceType === 'knowledge' && a.sourceId ? `knowledge-${a.sourceId}` : undefined,
        createdAt: a.createdAt.toISOString(),
      })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({
      nodes,
      edges,
      flowEvents,
      lastUpdatedAt: new Date().toISOString(),
    });
  } catch (error) {
    sendServerError(res, 'GET /neural-network', error);
  }
});

// Owner approves a knowledge draft
apiRouter.post('/knowledge/:id/approve', requireAuth, requirePermission('neural:review'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const knowledgeId = Number(req.params['id']);
    if (!Number.isInteger(knowledgeId)) {
      res.status(400).json({ error: 'ID catatan pengetahuan tidak valid.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(knowledgeRecords)
      .where(
        and(eq(knowledgeRecords.id, knowledgeId), eq(knowledgeRecords.organizationId, actor.organizationId)),
      );
    if (!existing) {
      res.status(404).json({ error: 'Catatan pengetahuan tidak ditemukan.' });
      return;
    }

    const now = new Date();
    const [updated] = await db
      .update(knowledgeRecords)
      .set({
        verificationStatus: 'verified',
        approvedByName: actor.effectiveName,
        approvedAt: now,
        updatedAt: now,
      })
      .where(eq(knowledgeRecords.id, knowledgeId))
      .returning();

    await db.insert(knowledgeVersions).values({
      organizationId: actor.organizationId,
      knowledgeId,
      versionNumber: existing.versionNumber,
      title: existing.title,
      summary: existing.summary,
      correctionReason: 'Pengesahan draf menjadi catatan pengetahuan resmi.',
      editorName: actor.effectiveName,
    });

    await logActivity({
      organizationId: actor.organizationId,
      projectId: existing.projectId,
      eventType: 'knowledge_verified',
      title: `Pengetahuan resmi disahkan: ${existing.code}`,
      summary: existing.title,
      actorName: actor.effectiveName,
      sourceType: 'knowledge',
      sourceId: knowledgeId,
      sourceLabel: existing.code,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Pengetahuan',
      action: 'Pengesahan Catatan Pengetahuan',
      actor,
      targetType: 'KnowledgeRecord',
      targetLabel: `${existing.code} · ${existing.title}`,
      detail: 'Draf disahkan menjadi catatan terverifikasi di Neural Network.',
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'knowledge:updated',
      payload: { knowledgeId },
    });

    res.json({ knowledge: updated });
  } catch (error) {
    sendServerError(res, 'POST /knowledge/:id/approve', error);
  }
});

// Create a new corrected version without erasing history
apiRouter.post('/knowledge/:id/correct', requireAuth, requirePermission('neural:review'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const knowledgeId = Number(req.params['id']);
    const { title, summary, preventionText, correctionReason } = req.body as {
      title?: string;
      summary?: string;
      preventionText?: string;
      correctionReason?: string;
    };

    if (!Number.isInteger(knowledgeId) || !summary?.trim() || !correctionReason?.trim()) {
      res.status(400).json({ error: 'Ringkasan pembaruan dan alasan koreksi wajib diisi.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(knowledgeRecords)
      .where(
        and(eq(knowledgeRecords.id, knowledgeId), eq(knowledgeRecords.organizationId, actor.organizationId)),
      );
    if (!existing) {
      res.status(404).json({ error: 'Catatan pengetahuan tidak ditemukan.' });
      return;
    }

    const nextVersion = existing.versionNumber + 1;
    const newTitle = title?.trim() || existing.title;

    // Preserve previous version in history if not yet recorded
    const prevVersions = await db
      .select()
      .from(knowledgeVersions)
      .where(eq(knowledgeVersions.knowledgeId, knowledgeId));
    if (prevVersions.length === 0) {
      await db.insert(knowledgeVersions).values({
        organizationId: actor.organizationId,
        knowledgeId,
        versionNumber: existing.versionNumber,
        title: existing.title,
        summary: existing.summary,
        correctionReason: 'Versi sebelumnya sebelum koreksi',
        editorName: existing.approvedByName ?? 'Office Pusat',
      });
    }

    const [updated] = await db
      .update(knowledgeRecords)
      .set({
        title: newTitle,
        summary: summary.trim(),
        preventionText: preventionText?.trim() ?? existing.preventionText,
        versionNumber: nextVersion,
        updatedAt: new Date(),
      })
      .where(eq(knowledgeRecords.id, knowledgeId))
      .returning();

    await db.insert(knowledgeVersions).values({
      organizationId: actor.organizationId,
      knowledgeId,
      versionNumber: nextVersion,
      title: newTitle,
      summary: summary.trim(),
      correctionReason: correctionReason.trim(),
      editorName: actor.effectiveName,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Pengetahuan',
      action: `Koreksi Versi Pengetahuan (v${existing.versionNumber} → v${nextVersion})`,
      actor,
      targetType: 'KnowledgeRecord',
      targetLabel: existing.code,
      detail: correctionReason.trim(),
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'knowledge:updated',
      payload: { knowledgeId, versionNumber: nextVersion },
    });

    res.json({ knowledge: updated });
  } catch (error) {
    sendServerError(res, 'POST /knowledge/:id/correct', error);
  }
});

// Verify or revoke a knowledge relation (revoked relations stay in history!)
apiRouter.post('/knowledge/relations/:id/review', requireAuth, requirePermission('neural:review'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const relationId = Number(req.params['id']);
    const { action, reason } = req.body as { action?: 'verify' | 'revoke'; reason?: string };

    if (!Number.isInteger(relationId) || (action !== 'verify' && action !== 'revoke')) {
      res.status(400).json({ error: 'Aksi tinjauan relasi tidak valid.' });
      return;
    }
    if (action === 'revoke' && !reason?.trim()) {
      res.status(400).json({ error: 'Pencabutan relasi wajib menyertakan alasan agar riwayat tetap dapat diaudit.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(knowledgeRelations)
      .where(
        and(eq(knowledgeRelations.id, relationId), eq(knowledgeRelations.organizationId, actor.organizationId)),
      );
    if (!existing) {
      res.status(404).json({ error: 'Relasi pengetahuan tidak ditemukan.' });
      return;
    }

    const [updated] = await db
      .update(knowledgeRelations)
      .set({
        verificationStatus: action === 'verify' ? 'verified' : 'revoked',
        revokedReason: action === 'revoke' ? reason!.trim() : null,
        updatedAt: new Date(),
      })
      .where(eq(knowledgeRelations.id, relationId))
      .returning();

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Pengetahuan',
      action: action === 'verify' ? 'Pengesahan Usulan Relasi AI' : 'Pencabutan Relasi Pengetahuan',
      actor,
      targetType: 'KnowledgeRelation',
      targetLabel: `${existing.fromLabel} → ${existing.relationType} → ${existing.toLabel}`,
      detail: action === 'verify' ? `Sumber terverifikasi: ${existing.sourceTitle}` : reason!.trim(),
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'knowledge:updated',
      payload: { relationId },
    });

    res.json({ relation: updated });
  } catch (error) {
    sendServerError(res, 'POST /knowledge/relations/:id/review', error);
  }
});

// ============================================================================
// 9. TAMBAH CABANG (Status Direncanakan, Validasi Nama Unik)
// ============================================================================
apiRouter.get('/branches', requireAuth, requirePermission('office:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const [list, mems] = await Promise.all([
      db
        .select()
        .from(branches)
        .where(eq(branches.organizationId, actor.organizationId))
        .orderBy(desc(branches.createdAt)),
      db.select().from(memberships).where(eq(memberships.organizationId, actor.organizationId)),
    ]);
    const memMap = new Map(mems.map((m) => [m.id, m.fullName]));
    res.json({
      branches: list.map((b) => ({
        ...b,
        picName: b.picMemberId ? memMap.get(b.picMemberId) ?? null : null,
        createdAt: b.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    sendServerError(res, 'GET /branches', error);
  }
});

apiRouter.post('/branches', requireAuth, requirePermission('branches:create'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const { name, city, country, picMemberId, address, notes } = req.body as {
      name?: string;
      city?: string;
      country?: string;
      picMemberId?: number | null;
      address?: string;
      notes?: string;
    };

    if (!name?.trim() || !city?.trim() || !country?.trim()) {
      res.status(400).json({ error: 'Nama cabang, kota, dan negara wajib diisi.' });
      return;
    }

    const existing = await db
      .select()
      .from(branches)
      .where(eq(branches.organizationId, actor.organizationId));

    const duplicate = existing.find(
      (b) => b.name.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    if (duplicate) {
      res.status(409).json({
        error: `Nama cabang "${name.trim()}" sudah terdaftar dalam organisasi. Gunakan nama yang unik.`,
      });
      return;
    }

    const slugPart = city
      .trim()
      .replace(/[^a-zA-Z]/g, '')
      .slice(0, 3)
      .toUpperCase() || 'CAB';
    const branchCode = `CAB-${slugPart}-${String(existing.length + 1).padStart(2, '0')}`;

    const [created] = await db
      .insert(branches)
      .values({
        organizationId: actor.organizationId,
        officeId: actor.officeId,
        branchCode,
        name: name.trim(),
        city: city.trim(),
        country: country.trim(),
        picMemberId: picMemberId ? Number(picMemberId) : null,
        address: address?.trim() || null,
        notes: notes?.trim() || null,
        status: 'Direncanakan',
        createdByName: actor.effectiveName,
      })
      .returning();

    await logActivity({
      organizationId: actor.organizationId,
      eventType: 'branch_created',
      title: `Cabang baru dicatat: ${created.name} (${created.branchCode})`,
      summary: `${created.city}, ${created.country} · Status awal Direncanakan (tanpa operasional cabang).`,
      actorName: actor.effectiveName,
      sourceType: 'branch',
      sourceId: created.id,
      sourceLabel: created.branchCode,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Organisasi',
      action: 'Pembuatan Catatan Cabang Direncanakan',
      actor,
      targetType: 'Branch',
      targetLabel: `${created.name} (${created.branchCode})`,
      detail: `Lokasi: ${created.city}, ${created.country}. Status awal: Direncanakan.`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'branch:created',
      payload: { branch: created },
    });

    res.status(201).json({ branch: created });
  } catch (error) {
    sendServerError(res, 'POST /branches', error);
  }
});

// ============================================================================
// 10. AKTIVITAS & AUDIT
// ============================================================================
apiRouter.get('/activity', requireAuth, requirePermission('activity:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const permittedProjectIds = await getPermittedProjectIds(actor);
    const [events, audits] = await Promise.all([
      db
        .select()
        .from(activityEvents)
        .where(eq(activityEvents.organizationId, actor.organizationId))
        .orderBy(desc(activityEvents.createdAt))
        .limit(120),
      hasPermission(actor, 'audit:read')
        ? db
            .select()
            .from(auditEvents)
            .where(eq(auditEvents.organizationId, actor.organizationId))
            .orderBy(desc(auditEvents.createdAt))
            .limit(80)
        : Promise.resolve([]),
    ]);

    const ownerOnlyEventTypes = new Set(['daily_brief', 'autonomous_command_completed']);
    const scopedEvents = events
      .filter((e) => {
        if (actor.effectiveIsOwner) return true;
        if (e.projectId !== null && permittedProjectIds && !permittedProjectIds.has(e.projectId)) {
          return false;
        }
        if (ownerOnlyEventTypes.has(e.eventType) && !hasPermission(actor, 'dashboard:read')) {
          return false;
        }
        return true;
      })
      .slice(0, 80);

    res.json({
      activities: scopedEvents.map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })),
      audits: audits.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() })),
      canViewAudit: hasPermission(actor, 'audit:read'),
      lastUpdatedAt: new Date().toISOString(),
    });
  } catch (error) {
    sendServerError(res, 'GET /activity', error);
  }
});

// ============================================================================
// 11. SERVER PUSAT
// ============================================================================
apiRouter.get('/server-status', requireAuth, requirePermission('server:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const rows = await db
      .select()
      .from(serverComponents)
      .where(eq(serverComponents.organizationId, actor.organizationId));

    const degradedCount = rows.filter((r) => r.status === 'Terdegradasi').length;
    const downCount = rows.filter((r) => r.status === 'Gangguan').length;
    const overallStatus = downCount > 0 ? 'Gangguan' : degradedCount > 0 ? 'Terdegradasi' : 'Normal';

    res.json({
      overallStatus,
      degradedCount,
      downCount,
      components: rows.map((r) => ({ ...r, lastCheckedAt: r.lastCheckedAt.toISOString() })),
      lastUpdatedAt: new Date().toISOString(),
    });
  } catch (error) {
    sendServerError(res, 'GET /server-status', error);
  }
});

apiRouter.post('/server-status/check', requireAuth, requirePermission('server:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const now = new Date();
    await db
      .update(serverComponents)
      .set({ lastCheckedAt: now })
      .where(eq(serverComponents.organizationId, actor.organizationId));

    const rows = await db
      .select()
      .from(serverComponents)
      .where(eq(serverComponents.organizationId, actor.organizationId));

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Server Pusat',
      action: 'Pemeriksaan Status Server',
      actor,
      targetType: 'ServerComponents',
      targetLabel: `Org #${actor.organizationId}`,
      detail: 'Pemeriksaan manual status komponen Server Pusat dijalankan.',
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'server:updated',
      payload: { checkedAt: now.toISOString() },
    });

    res.json({
      components: rows.map((r) => ({ ...r, lastCheckedAt: r.lastCheckedAt.toISOString() })),
      lastUpdatedAt: now.toISOString(),
    });
  } catch (error) {
    sendServerError(res, 'POST /server-status/check', error);
  }
});

// ============================================================================
// 12. PENGATURAN (Owner Only — Organisasi, Retensi, Notifikasi, Izin Member & Agen)
// ============================================================================
apiRouter.get('/settings', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, actor.organizationId));
    const [mems, roles, agents] = await Promise.all([
      db.select().from(memberships).where(eq(memberships.organizationId, actor.organizationId)),
      db.select().from(jobRoles).where(eq(jobRoles.organizationId, actor.organizationId)),
      db.select().from(agentProfiles).where(eq(agentProfiles.organizationId, actor.organizationId)),
    ]);
    const roleMap = new Map(roles.map((r) => [r.id, r]));

    res.json({
      organization: org,
      members: mems.map((m) => {
        const r = roleMap.get(m.jobRoleId);
        return {
          id: m.id,
          fullName: m.fullName,
          email: m.email,
          isOwner: m.isOwner,
          jobRoleName: r?.name ?? 'Karyawan',
          department: r?.department ?? 'Office Pusat',
          permissions: safeJsonArray(m.permissionsJson),
        };
      }),
      agents: agents.map((a) => ({
        id: a.id,
        code: a.code,
        name: a.name,
        roleTitle: a.roleTitle,
        status: a.status,
        skills: safeJsonArray(a.skillsJson),
        dataPermissions: safeJsonArray(a.dataPermissionsJson),
        actionPermissions: safeJsonArray(a.actionPermissionsJson),
      })),
    });
  } catch (error) {
    sendServerError(res, 'GET /settings', error);
  }
});

apiRouter.patch('/settings/organization', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const {
      name,
      industry,
      retentionDays,
      notifyApprovals,
      notifyCriticalIssues,
      notifyServiceIncidents,
      notifyKnowledgeReviews,
    } = req.body as {
      name?: string;
      industry?: string;
      retentionDays?: number;
      notifyApprovals?: boolean;
      notifyCriticalIssues?: boolean;
      notifyServiceIncidents?: boolean;
      notifyKnowledgeReviews?: boolean;
    };

    const [updated] = await db
      .update(organizations)
      .set({
        ...(name?.trim() ? { name: name.trim() } : {}),
        ...(industry?.trim() ? { industry: industry.trim() } : {}),
        ...(typeof retentionDays === 'number' && retentionDays >= 30 && retentionDays <= 3650
          ? { retentionDays }
          : {}),
        ...(typeof notifyApprovals === 'boolean' ? { notifyApprovals } : {}),
        ...(typeof notifyCriticalIssues === 'boolean' ? { notifyCriticalIssues } : {}),
        ...(typeof notifyServiceIncidents === 'boolean' ? { notifyServiceIncidents } : {}),
        ...(typeof notifyKnowledgeReviews === 'boolean' ? { notifyKnowledgeReviews } : {}),
      })
      .where(eq(organizations.id, actor.organizationId))
      .returning();

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Pengaturan',
      action: 'Pembaruan Konfigurasi Organisasi & Retensi',
      actor,
      targetType: 'Organization',
      targetLabel: updated.name,
      detail: `Retensi: ${updated.retentionDays} hari.`,
    });

    res.json({ organization: updated });
  } catch (error) {
    sendServerError(res, 'PATCH /settings/organization', error);
  }
});

apiRouter.patch('/settings/members/:id/permissions', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const memberId = Number(req.params['id']);
    const { permissions } = req.body as { permissions?: string[] };

    if (!Number.isInteger(memberId) || !Array.isArray(permissions)) {
      res.status(400).json({ error: 'Daftar izin tidak valid.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(memberships)
      .where(and(eq(memberships.id, memberId), eq(memberships.organizationId, actor.organizationId)));
    if (!existing) {
      res.status(404).json({ error: 'Karyawan tidak ditemukan.' });
      return;
    }
    if (existing.isOwner) {
      res.status(400).json({ error: 'Izin penuh Owner tidak dapat dicabut melalui matriks karyawan.' });
      return;
    }

    const cleaned = permissions.map(String);
    await db
      .update(memberships)
      .set({ permissionsJson: JSON.stringify(cleaned) })
      .where(eq(memberships.id, memberId));

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Otorisasi & Izin',
      action: 'Perubahan Izin Karyawan',
      actor,
      targetType: 'Membership',
      targetLabel: existing.fullName,
      detail: `Total ${cleaned.length} izin aktif diterapkan secara deny-by-default.`,
    });

    res.json({ ok: true, permissions: cleaned });
  } catch (error) {
    sendServerError(res, 'PATCH /settings/members/:id/permissions', error);
  }
});

apiRouter.patch('/settings/agents/:id', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const agentId = Number(req.params['id']);
    const { status, dataPermissions, actionPermissions } = req.body as {
      status?: string;
      dataPermissions?: string[];
      actionPermissions?: string[];
    };

    if (!Number.isInteger(agentId)) {
      res.status(400).json({ error: 'ID agen tidak valid.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(agentProfiles)
      .where(and(eq(agentProfiles.id, agentId), eq(agentProfiles.organizationId, actor.organizationId)));
    if (!existing) {
      res.status(404).json({ error: 'Agen tidak ditemukan.' });
      return;
    }

    const [updated] = await db
      .update(agentProfiles)
      .set({
        ...(status ? { status } : {}),
        ...(Array.isArray(dataPermissions)
          ? { dataPermissionsJson: JSON.stringify(dataPermissions.map(String)) }
          : {}),
        ...(Array.isArray(actionPermissions)
          ? { actionPermissionsJson: JSON.stringify(actionPermissions.map(String)) }
          : {}),
      })
      .where(eq(agentProfiles.id, agentId))
      .returning();

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Agen AI',
      action: 'Perubahan Izin & Status Agen',
      actor,
      targetType: 'AgentProfile',
      targetLabel: `${existing.code} · ${existing.name}`,
      detail: `Status: ${updated.status}. Izin data dan tindakan diperbarui terpisah dari skills.`,
    });

    res.json({ agent: updated });
  } catch (error) {
    sendServerError(res, 'PATCH /settings/agents/:id', error);
  }
});

// ============================================================================
// 12B. MANAJEMEN KARYAWAN & AGEN AI KHUSUS (Owner Only — Create, Update, Delete)
// ============================================================================
apiRouter.post('/members', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const {
      fullName,
      email,
      jobRoleId,
      customRoleName,
      customDepartment,
      customAccentColor,
      skills = [],
      officeZone = 'project_zone',
      deskSlot,
      currentActivity,
      createDedicatedAgent = false,
      agentName,
      agentRoleTitle,
      agentSkills = [],
      agentDataPermissions = [],
      agentActionPermissions = [],
    } = req.body as {
      fullName?: string;
      email?: string;
      jobRoleId?: number | null;
      customRoleName?: string;
      customDepartment?: string;
      customAccentColor?: string;
      skills?: string[];
      officeZone?: string;
      deskSlot?: number | null;
      currentActivity?: string;
      createDedicatedAgent?: boolean;
      agentName?: string;
      agentRoleTitle?: string;
      agentSkills?: string[];
      agentDataPermissions?: string[];
      agentActionPermissions?: string[];
    };

    if (!fullName?.trim() || !email?.trim()) {
      res.status(400).json({ error: 'Nama lengkap dan email karyawan wajib diisi.' });
      return;
    }

    let resolvedRoleId = jobRoleId ? Number(jobRoleId) : null;
    let resolvedRoleName = customRoleName?.trim() || 'Staf Office Pusat';

    if (customRoleName?.trim()) {
      const [newRole] = await db
        .insert(jobRoles)
        .values({
          organizationId: actor.organizationId,
          name: customRoleName.trim(),
          department: customDepartment?.trim() || 'Office Pusat',
          accentColor: customAccentColor?.trim() || '#14B8A6',
          defaultSkillsJson: JSON.stringify(skills.map((s) => String(s).trim()).filter(Boolean)),
          responsibilities: `Menjalankan tugas jabatan ${customRoleName.trim()} di ${customDepartment?.trim() || 'Office Pusat'}.`,
        })
        .returning();
      resolvedRoleId = newRole.id;
      resolvedRoleName = newRole.name;
    } else if (resolvedRoleId) {
      const [existingRole] = await db
        .select()
        .from(jobRoles)
        .where(and(eq(jobRoles.id, resolvedRoleId), eq(jobRoles.organizationId, actor.organizationId)));
      if (!existingRole) {
        res.status(400).json({ error: 'Jabatan yang dipilih tidak ditemukan.' });
        return;
      }
      resolvedRoleName = existingRole.name;
    } else {
      res.status(400).json({ error: 'Pilih jabatan yang tersedia atau buat nama jabatan baru.' });
      return;
    }

    const existingMembers = await db
      .select({ id: memberships.id, deskSlot: memberships.deskSlot })
      .from(memberships)
      .where(eq(memberships.organizationId, actor.organizationId));

    const cleanedSkills = Array.isArray(skills)
      ? skills.map((s) => String(s).trim()).filter(Boolean)
      : [];

    const defaultEmployeePerms: PermissionKey[] = [
      'office:read',
      'projects:read',
      'issues:read',
      'documents:read',
      'chat:read',
      'chat:write',
      'activity:read',
    ];

    const computedDeskSlot =
      typeof deskSlot === 'number' && Number.isInteger(deskSlot) && deskSlot >= 1
        ? deskSlot
        : existingMembers.length + 1;

    const [createdMember] = await db
      .insert(memberships)
      .values({
        organizationId: actor.organizationId,
        officeId: actor.officeId,
        jobRoleId: resolvedRoleId,
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        isOwner: false,
        skillsJson: JSON.stringify(cleanedSkills),
        permissionsJson: JSON.stringify(defaultEmployeePerms),
        officeZone: officeZone || 'project_zone',
        deskSlot: computedDeskSlot,
        currentActivity:
          currentActivity?.trim() || `Bekerja sebagai ${resolvedRoleName} di Office Pusat`,
        avatarStyle: 'teal',
      })
      .returning();

    // Auto-enroll into the General Office Pusat channel so they can coordinate right away
    const [generalCh] = await db
      .select()
      .from(channels)
      .where(and(eq(channels.organizationId, actor.organizationId), eq(channels.channelType, 'general')));
    if (generalCh) {
      await db.insert(channelMembers).values({
        organizationId: actor.organizationId,
        channelId: generalCh.id,
        memberId: createdMember.id,
      });
    }

    let createdAgent = null;
    if (createDedicatedAgent) {
      const existingAgents = await db
        .select({ id: agentProfiles.id })
        .from(agentProfiles)
        .where(eq(agentProfiles.organizationId, actor.organizationId));
      const agCode = `AGT-KRY-${String(existingAgents.length + 1).padStart(2, '0')}`;
      const cleanAgSkills = (Array.isArray(agentSkills) ? agentSkills : [])
        .map((s) => String(s).trim())
        .filter(Boolean);
      const cleanDataPerms = (Array.isArray(agentDataPermissions) ? agentDataPermissions : [])
        .map((s) => String(s).trim())
        .filter(Boolean);
      const cleanActionPerms = (Array.isArray(agentActionPermissions) ? agentActionPermissions : [])
        .map((s) => String(s).trim())
        .filter(Boolean);

      const finalAgentName = agentName?.trim() || `Asisten AI ${fullName.trim().split(' ')[0]}`;
      const finalAgentRole = agentRoleTitle?.trim() || `Agen Khusus ${resolvedRoleName}`;

      const [newAgent] = await db
        .insert(agentProfiles)
        .values({
          organizationId: actor.organizationId,
          jobRoleId: resolvedRoleId,
          code: agCode,
          name: finalAgentName,
          roleTitle: finalAgentRole,
          description: `Agen AI khusus yang mendampingi ${fullName.trim()} (${resolvedRoleName}) dengan izin data dan tindakan terpisah dari skills.`,
          status: 'Aktif',
          skillsJson: JSON.stringify(
            cleanAgSkills.length > 0 ? cleanAgSkills : cleanedSkills.slice(0, 4),
          ),
          dataPermissionsJson: JSON.stringify(
            cleanDataPerms.length > 0
              ? cleanDataPerms
              : ['Membaca dokumen proyek dan pengetahuan terverifikasi yang diizinkan Owner'],
          ),
          actionPermissionsJson: JSON.stringify(
            cleanActionPerms.length > 0
              ? cleanActionPerms
              : ['Menyusun draf ringkasan kerja & catatan tindak lanjut (tanpa perubahan status otomatis)'],
          ),
          requiresOwnerApprovalForJson: JSON.stringify([
            'Perubahan status proyek/isu resmi',
            'Pengiriman dokumen lintas divisi di luar cakupan izin',
          ]),
          assignedMemberId: createdMember.id,
          officeZone: officeZone || 'ai_station',
          currentActivity: `Mendampingi ${fullName.trim()} sesuai izin Owner`,
        })
        .returning();

      createdAgent = newAgent;

      await db
        .update(memberships)
        .set({ assignedAgentId: newAgent.id })
        .where(eq(memberships.id, createdMember.id));
    }

    await logActivity({
      organizationId: actor.organizationId,
      eventType: 'member_created',
      title: `Karyawan baru bergabung: ${createdMember.fullName} (${resolvedRoleName})`,
      summary: createdAgent
        ? `Meja #${computedDeskSlot} · Dilengkapi agen AI khusus ${createdAgent.name} (${createdAgent.code}).`
        : `Meja #${computedDeskSlot} · Skills: ${cleanedSkills.join(', ') || 'Standar jabatan'}.`,
      actorName: actor.effectiveName,
      sourceType: 'member',
      sourceId: createdMember.id,
      sourceLabel: `KRY-${createdMember.id}`,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Karyawan & Agen',
      action: 'Penambahan Karyawan Baru',
      actor,
      targetType: 'Membership',
      targetLabel: `${createdMember.fullName} · ${resolvedRoleName}`,
      detail: createdAgent
        ? `Ditambahkan bersama agen khusus ${createdAgent.name} (${createdAgent.code}) dengan izin terpisah.`
        : 'Ditambahkan dengan izin dasar deny-by-default Office Pusat.',
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'member:updated',
      payload: { memberId: createdMember.id, agentId: createdAgent?.id ?? null },
    });

    res.status(201).json({ member: createdMember, agent: createdAgent });
  } catch (error) {
    sendServerError(res, 'POST /members', error);
  }
});

apiRouter.patch('/members/:id', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const memberId = Number(req.params['id']);
    if (!Number.isInteger(memberId)) {
      res.status(400).json({ error: 'ID karyawan tidak valid.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(memberships)
      .where(and(eq(memberships.id, memberId), eq(memberships.organizationId, actor.organizationId)));
    if (!existing) {
      res.status(404).json({ error: 'Karyawan tidak ditemukan.' });
      return;
    }

    const {
      fullName,
      email,
      jobRoleId,
      customRoleName,
      customDepartment,
      customAccentColor,
      skills,
      officeZone,
      deskSlot,
      avatarStyle,
      officeId,
      currentActivity,
      createOrUpdateAgent = false,
      agentName,
      agentRoleTitle,
      agentSkills,
      agentDataPermissions,
      agentActionPermissions,
    } = req.body as {
      fullName?: string;
      email?: string;
      jobRoleId?: number | null;
      customRoleName?: string;
      customDepartment?: string;
      customAccentColor?: string;
      skills?: string[];
      officeZone?: string;
      deskSlot?: number | null;
      avatarStyle?: string;
      officeId?: number | null;
      currentActivity?: string;
      createOrUpdateAgent?: boolean;
      agentName?: string;
      agentRoleTitle?: string;
      agentSkills?: string[];
      agentDataPermissions?: string[];
      agentActionPermissions?: string[];
    };

    let resolvedRoleId = existing.jobRoleId;
    let resolvedRoleName = '';

    if (customRoleName?.trim()) {
      const [newRole] = await db
        .insert(jobRoles)
        .values({
          organizationId: actor.organizationId,
          name: customRoleName.trim(),
          department: customDepartment?.trim() || 'Office Pusat',
          accentColor: customAccentColor?.trim() || '#14B8A6',
          defaultSkillsJson: JSON.stringify(
            Array.isArray(skills) ? skills.map((s) => String(s).trim()).filter(Boolean) : [],
          ),
          responsibilities: `Menjalankan tugas jabatan ${customRoleName.trim()}.`,
        })
        .returning();
      resolvedRoleId = newRole.id;
      resolvedRoleName = newRole.name;
    } else if (jobRoleId && Number.isInteger(Number(jobRoleId))) {
      const [foundRole] = await db
        .select()
        .from(jobRoles)
        .where(and(eq(jobRoles.id, Number(jobRoleId)), eq(jobRoles.organizationId, actor.organizationId)));
      if (foundRole) {
        resolvedRoleId = foundRole.id;
        resolvedRoleName = foundRole.name;
      }
    }

    if (!resolvedRoleName) {
      const [r] = await db.select().from(jobRoles).where(eq(jobRoles.id, resolvedRoleId));
      resolvedRoleName = r?.name ?? 'Karyawan';
    }

    const cleanedSkills = Array.isArray(skills)
      ? skills.map((s) => String(s).trim()).filter(Boolean)
      : undefined;

    const [updatedMember] = await db
      .update(memberships)
      .set({
        ...(fullName?.trim() ? { fullName: fullName.trim() } : {}),
        ...(email?.trim() ? { email: email.trim().toLowerCase() } : {}),
        jobRoleId: resolvedRoleId,
        ...(cleanedSkills ? { skillsJson: JSON.stringify(cleanedSkills) } : {}),
        ...(officeZone ? { officeZone } : {}),
        ...(typeof deskSlot === 'number' && Number.isInteger(deskSlot) ? { deskSlot } : {}),
        ...(avatarStyle?.trim() ? { avatarStyle: avatarStyle.trim() } : {}),
        ...(typeof officeId === 'number' && Number.isInteger(officeId) ? { officeId } : {}),
        ...(currentActivity?.trim() ? { currentActivity: currentActivity.trim() } : {}),
      })
      .where(eq(memberships.id, memberId))
      .returning();

    let linkedAgent = null;
    if (createOrUpdateAgent) {
      const existingAgentList = await db
        .select()
        .from(agentProfiles)
        .where(
          and(
            eq(agentProfiles.organizationId, actor.organizationId),
            eq(agentProfiles.assignedMemberId, memberId),
          ),
        );

      const cleanAgSkills = Array.isArray(agentSkills)
        ? agentSkills.map((s) => String(s).trim()).filter(Boolean)
        : undefined;
      const cleanDataPerms = Array.isArray(agentDataPermissions)
        ? agentDataPermissions.map((s) => String(s).trim()).filter(Boolean)
        : undefined;
      const cleanActionPerms = Array.isArray(agentActionPermissions)
        ? agentActionPermissions.map((s) => String(s).trim()).filter(Boolean)
        : undefined;

      if (existingAgentList[0]) {
        const [updAg] = await db
          .update(agentProfiles)
          .set({
            jobRoleId: resolvedRoleId,
            ...(agentName?.trim() ? { name: agentName.trim() } : {}),
            ...(agentRoleTitle?.trim() ? { roleTitle: agentRoleTitle.trim() } : {}),
            ...(cleanAgSkills ? { skillsJson: JSON.stringify(cleanAgSkills) } : {}),
            ...(cleanDataPerms ? { dataPermissionsJson: JSON.stringify(cleanDataPerms) } : {}),
            ...(cleanActionPerms ? { actionPermissionsJson: JSON.stringify(cleanActionPerms) } : {}),
          })
          .where(eq(agentProfiles.id, existingAgentList[0].id))
          .returning();
        linkedAgent = updAg;
      } else {
        const allAgents = await db
          .select({ id: agentProfiles.id })
          .from(agentProfiles)
          .where(eq(agentProfiles.organizationId, actor.organizationId));
        const agCode = `AGT-KRY-${String(allAgents.length + 1).padStart(2, '0')}`;
        const [newAg] = await db
          .insert(agentProfiles)
          .values({
            organizationId: actor.organizationId,
            jobRoleId: resolvedRoleId,
            code: agCode,
            name: agentName?.trim() || `Asisten AI ${updatedMember.fullName.split(' ')[0]}`,
            roleTitle: agentRoleTitle?.trim() || `Agen Khusus ${resolvedRoleName}`,
            description: `Agen AI khusus untuk mendampingi ${updatedMember.fullName} (${resolvedRoleName}).`,
            status: 'Aktif',
            skillsJson: JSON.stringify(
              cleanAgSkills && cleanAgSkills.length > 0
                ? cleanAgSkills
                : cleanedSkills ?? safeJsonArray(updatedMember.skillsJson),
            ),
            dataPermissionsJson: JSON.stringify(
              cleanDataPerms && cleanDataPerms.length > 0
                ? cleanDataPerms
                : ['Membaca dokumen proyek dan pengetahuan terverifikasi yang diizinkan Owner'],
            ),
            actionPermissionsJson: JSON.stringify(
              cleanActionPerms && cleanActionPerms.length > 0
                ? cleanActionPerms
                : ['Menyusun draf ringkasan kerja & catatan tindak lanjut'],
            ),
            requiresOwnerApprovalForJson: JSON.stringify([
              'Perubahan status proyek/isu resmi',
              'Pengiriman dokumen di luar cakupan izin',
            ]),
            assignedMemberId: memberId,
            officeZone: updatedMember.officeZone,
            currentActivity: `Mendampingi ${updatedMember.fullName}`,
          })
          .returning();
        linkedAgent = newAg;

        await db
          .update(memberships)
          .set({ assignedAgentId: newAg.id })
          .where(eq(memberships.id, memberId));
      }
    }

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Karyawan & Agen',
      action: 'Pembaruan Profil Karyawan',
      actor,
      targetType: 'Membership',
      targetLabel: `${updatedMember.fullName} · ${resolvedRoleName}`,
      detail: linkedAgent
        ? `Profil, skills, dan agen khusus ${linkedAgent.name} diperbarui.`
        : 'Profil jabatan dan skills karyawan diperbarui.',
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'member:updated',
      payload: { memberId: updatedMember.id, agentId: linkedAgent?.id ?? null },
    });

    res.json({ member: updatedMember, agent: linkedAgent });
  } catch (error) {
    sendServerError(res, 'PATCH /members/:id', error);
  }
});

apiRouter.delete('/members/:id', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const memberId = Number(req.params['id']);
    if (!Number.isInteger(memberId)) {
      res.status(400).json({ error: 'ID karyawan tidak valid.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(memberships)
      .where(and(eq(memberships.id, memberId), eq(memberships.organizationId, actor.organizationId)));
    if (!existing) {
      res.status(404).json({ error: 'Karyawan tidak ditemukan.' });
      return;
    }
    if (existing.isOwner) {
      res.status(400).json({ error: 'Akun Owner utama tidak dapat dihapus.' });
      return;
    }

    // Safely detach optional foreign keys before removing membership
    await Promise.all([
      db.delete(channelMembers).where(eq(channelMembers.memberId, memberId)),
      db.delete(projectMembers).where(eq(projectMembers.memberId, memberId)),
      db.update(branches).set({ picMemberId: null }).where(eq(branches.picMemberId, memberId)),
      db.update(projects).set({ ownerMemberId: null }).where(eq(projects.ownerMemberId, memberId)),
      db.update(issues).set({ assigneeMemberId: null }).where(eq(issues.assigneeMemberId, memberId)),
      db.update(issues).set({ reporterMemberId: null }).where(eq(issues.reporterMemberId, memberId)),
      db.update(documents).set({ ownerMemberId: null }).where(eq(documents.ownerMemberId, memberId)),
      db.update(knowledgeRecords).set({ ownerMemberId: null }).where(eq(knowledgeRecords.ownerMemberId, memberId)),
      db.update(messages).set({ senderMemberId: null }).where(eq(messages.senderMemberId, memberId)),
      db.update(agentRuns).set({ callerMemberId: null }).where(eq(agentRuns.callerMemberId, memberId)),
      db.update(projectTransitions).set({ actorMemberId: null }).where(eq(projectTransitions.actorMemberId, memberId)),
      db.update(issueTransitions).set({ actorMemberId: null }).where(eq(issueTransitions.actorMemberId, memberId)),
      db.update(projectTasks).set({ assigneeMemberId: null }).where(eq(projectTasks.assigneeMemberId, memberId)),
      db
        .update(agentProfiles)
        .set({ assignedMemberId: null, status: 'Dijeda' })
        .where(eq(agentProfiles.assignedMemberId, memberId)),
    ]);

    await db.delete(memberships).where(eq(memberships.id, memberId));

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Karyawan & Agen',
      action: 'Penghapusan Karyawan',
      actor,
      targetType: 'Membership',
      targetLabel: existing.fullName,
      detail: 'Karyawan dihapus dari daftar aktif Office Pusat dan agen khusus terkait dijeda.',
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'member:updated',
      payload: { deletedMemberId: memberId },
    });

    res.json({ ok: true });
  } catch (error) {
    sendServerError(res, 'DELETE /members/:id', error);
  }
});

// Global scoped search across Office AI
apiRouter.get('/search', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const q = (typeof req.query['q'] === 'string' ? req.query['q'] : '').trim().toLowerCase();
    if (q.length < 2) {
      res.json({ results: [] });
      return;
    }

    const permittedProjectIds = await getPermittedProjectIds(actor);
    const [projs, iss, docs, knows] = await Promise.all([
      hasPermission(actor, 'projects:read')
        ? db.select().from(projects).where(eq(projects.organizationId, actor.organizationId))
        : Promise.resolve([]),
      hasPermission(actor, 'issues:read')
        ? db.select().from(issues).where(eq(issues.organizationId, actor.organizationId))
        : Promise.resolve([]),
      hasPermission(actor, 'documents:read')
        ? db.select().from(documents).where(eq(documents.organizationId, actor.organizationId))
        : Promise.resolve([]),
      hasPermission(actor, 'neural:read')
        ? db.select().from(knowledgeRecords).where(eq(knowledgeRecords.organizationId, actor.organizationId))
        : Promise.resolve([]),
    ]);

    const results: Array<{ type: string; code: string; title: string; subtitle: string; route: string }> = [];

    for (const p of projs) {
      if (permittedProjectIds && !permittedProjectIds.has(p.id)) continue;
      if (p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q)) {
        results.push({ type: 'Proyek', code: p.code, title: p.name, subtitle: p.status, route: 'office-pusat' });
      }
    }
    for (const i of iss) {
      if (permittedProjectIds && !permittedProjectIds.has(i.projectId)) continue;
      if (i.title.toLowerCase().includes(q) || i.code.toLowerCase().includes(q)) {
        results.push({ type: 'Isu', code: i.code, title: i.title, subtitle: `${i.status} · ${i.severity}`, route: 'office-pusat' });
      }
    }
    for (const d of docs) {
      if (!canReadDocument(actor, d, permittedProjectIds)) continue;
      if (d.title.toLowerCase().includes(q) || d.code.toLowerCase().includes(q)) {
        results.push({ type: 'Dokumen', code: d.code, title: d.title, subtitle: d.category, route: 'office-pusat' });
      }
    }
    for (const k of knows) {
      if (!canReadKnowledgeScope(actor, k.accessScope, k.projectId, permittedProjectIds)) continue;
      if (k.title.toLowerCase().includes(q) || k.code.toLowerCase().includes(q)) {
        results.push({
          type: 'Pengetahuan',
          code: k.code,
          title: k.title,
          subtitle: k.verificationStatus === 'verified' ? 'Terverifikasi' : 'Draf',
          route: 'neural-network',
        });
      }
    }

    res.json({ results: results.slice(0, 12) });
  } catch (error) {
    sendServerError(res, 'GET /search', error);
  }
});

// ============================================================================
// 13. RINGKASAN HARIAN OWNER (DAILY BRIEF AI — #3)
// ============================================================================
apiRouter.get('/dashboard/daily-brief', requireAuth, requirePermission('dashboard:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const rows = await db
      .select()
      .from(dailyBriefs)
      .where(eq(dailyBriefs.organizationId, actor.organizationId))
      .orderBy(desc(dailyBriefs.createdAt))
      .limit(5);

    res.json({
      briefs: rows.map((b) => ({
        id: b.id,
        briefDate: b.briefDate,
        headline: b.headline,
        summary: b.summary,
        highlights: parseJsonSafe<string[]>(b.highlightsJson, []),
        risks: parseJsonSafe<string[]>(b.risksJson, []),
        nextActions: parseJsonSafe<string[]>(b.nextActionsJson, []),
        generatedByName: b.generatedByName,
        createdAt: b.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    sendServerError(res, 'GET /dashboard/daily-brief', error);
  }
});

apiRouter.post('/dashboard/daily-brief', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const [orgRow] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, actor.organizationId));
    const [allProjects, allIssues, allApprovals, recentActs] = await Promise.all([
      db.select().from(projects).where(eq(projects.organizationId, actor.organizationId)),
      db.select().from(issues).where(eq(issues.organizationId, actor.organizationId)),
      db.select().from(agentApprovals).where(eq(agentApprovals.organizationId, actor.organizationId)),
      db
        .select()
        .from(activityEvents)
        .where(eq(activityEvents.organizationId, actor.organizationId))
        .orderBy(desc(activityEvents.createdAt))
        .limit(12),
    ]);

    const activeProjs = allProjects.filter((p) => ACTIVE_PROJECT_STATUSES.includes(p.status as ProjectStatus));
    const openIss = allIssues.filter((i) => OPEN_ISSUE_STATUSES.includes(i.status as IssueStatus));
    const pendingApp = allApprovals.filter((a) => a.status === 'Menunggu');

    const dateLabel = new Date().toLocaleDateString('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    const aiBrief = await generateDailyOwnerBrief({
      orgName: orgRow?.name ?? 'Office AI',
      dateLabel,
      projectsSummary: activeProjs
        .map((p) => `- [${p.code}] ${p.name} (${p.status})${p.blockerNote ? ` · Hambatan: ${p.blockerNote}` : ''}`)
        .join('\n'),
      issuesSummary: openIss
        .slice(0, 10)
        .map((i) => `- [${i.code}] ${i.title} (${i.severity} · ${i.status})`)
        .join('\n'),
      approvalsSummary: pendingApp
        .slice(0, 8)
        .map((a) => `- ${a.title} (${a.actionType}, oleh ${a.requestedByName})`)
        .join('\n'),
      activitiesSummary: recentActs.map((a) => `- ${a.title} oleh ${a.actorName}`).join('\n'),
    });

    const briefDate = new Date().toISOString().slice(0, 10);
    const [saved] = await db
      .insert(dailyBriefs)
      .values({
        organizationId: actor.organizationId,
        briefDate,
        headline: aiBrief.headline,
        summary: aiBrief.summary,
        highlightsJson: JSON.stringify(aiBrief.highlights),
        risksJson: JSON.stringify(aiBrief.risks),
        nextActionsJson: JSON.stringify(aiBrief.nextActions),
        generatedByName: actor.effectiveName,
      })
      .returning();

    await logActivity({
      organizationId: actor.organizationId,
      eventType: 'daily_brief',
      title: `Ringkasan Harian Owner disusun (${briefDate})`,
      summary: aiBrief.headline,
      actorName: actor.effectiveName,
      sourceType: 'dashboard',
      sourceId: saved.id,
      sourceLabel: `BRIEF-${saved.id}`,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Dashboard Owner',
      action: 'Penyusunan Ringkasan Harian AI',
      actor,
      targetType: 'DailyBrief',
      targetLabel: `BRIEF-${saved.id}`,
      detail: `Ringkasan harian ${briefDate} disusun oleh Owner.`,
    });

    res.status(201).json({
      brief: {
        id: saved.id,
        briefDate: saved.briefDate,
        headline: saved.headline,
        summary: saved.summary,
        highlights: aiBrief.highlights,
        risks: aiBrief.risks,
        nextActions: aiBrief.nextActions,
        generatedByName: saved.generatedByName,
        createdAt: saved.createdAt.toISOString(),
      },
    });
  } catch (error) {
    console.error('Daily brief error:', error);
    const msg = error instanceof Error ? error.message : 'Gagal menyusun Ringkasan Harian AI.';
    res.status(502).json({ error: msg });
  }
});

// ============================================================================
// 14. NOTULEN RAPAT OTOMATIS PER KANAL CHAT (#3)
// ============================================================================
apiRouter.get('/chat/channels/:id/minutes', requireAuth, requirePermission('chat:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const channelId = Number(req.params['id']);
    if (!Number.isInteger(channelId)) {
      res.status(400).json({ error: 'ID kanal tidak valid.' });
      return;
    }
    const permitted = await getPermittedChannelIds(actor);
    if (permitted && !permitted.has(channelId)) {
      res.status(403).json({ error: 'Akses ditolak untuk membaca notulen kanal ini.' });
      return;
    }

    const rows = await db
      .select()
      .from(meetingMinutes)
      .where(
        and(eq(meetingMinutes.organizationId, actor.organizationId), eq(meetingMinutes.channelId, channelId)),
      )
      .orderBy(desc(meetingMinutes.createdAt))
      .limit(10);

    res.json({
      minutes: rows.map((m) => ({
        id: m.id,
        channelId: m.channelId,
        projectId: m.projectId,
        title: m.title,
        summary: m.summary,
        decisions: parseJsonSafe<string[]>(m.decisionsJson, []),
        actionItems: parseJsonSafe<Array<{ task: string; owner: string; priority: string }>>(m.actionItemsJson, []),
        createdByName: m.createdByName,
        createdAt: m.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    sendServerError(res, 'GET /chat/channels/:id/minutes', error);
  }
});

apiRouter.post('/chat/channels/:id/minutes', requireAuth, requirePermission('chat:write'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const channelId = Number(req.params['id']);
    if (!Number.isInteger(channelId)) {
      res.status(400).json({ error: 'ID kanal tidak valid.' });
      return;
    }
    const channelAccess = await getChannelAccess(actor, channelId);
    if (!channelAccess.isMember || !channelAccess.canWrite) {
      await logAudit({
        organizationId: actor.organizationId,
        category: 'Keamanan',
        action: 'Akses Ditolak — Penyusunan Notulen',
        actor,
        targetType: 'Channel',
        targetLabel: `Channel #${channelId}`,
        detail: 'Pengguna tanpa keanggotaan atau izin tulis mencoba menyusun notulen rapat.',
      });
      res.status(403).json({ error: 'Akses ditolak untuk menyusun notulen kanal ini.' });
      return;
    }

    const [channel] = await db
      .select()
      .from(channels)
      .where(and(eq(channels.id, channelId), eq(channels.organizationId, actor.organizationId)));
    if (!channel) {
      res.status(404).json({ error: 'Kanal tidak ditemukan.' });
      return;
    }

    const msgRows = await db
      .select()
      .from(messages)
      .where(and(eq(messages.organizationId, actor.organizationId), eq(messages.channelId, channelId)))
      .orderBy(desc(messages.createdAt))
      .limit(35);

    const safeMessages = msgRows.filter((m) => !m.isPrivate && !m.isSensitive).reverse();
    if (safeMessages.length === 0) {
      res.status(400).json({ error: 'Belum ada pesan kerja non-sensitif di kanal ini untuk dirangkum.' });
      return;
    }

    const transcript = safeMessages
      .map((m) => `[${m.senderName} (${m.senderRoleLabel})]: ${m.content}`)
      .join('\n');

    const aiMinutes = await generateMeetingMinutes({
      channelName: channel.name,
      channelDescription: channel.description,
      transcript,
    });

    const [saved] = await db
      .insert(meetingMinutes)
      .values({
        organizationId: actor.organizationId,
        channelId: channel.id,
        projectId: channel.projectId,
        title: aiMinutes.title,
        summary: aiMinutes.summary,
        decisionsJson: JSON.stringify(aiMinutes.decisions),
        actionItemsJson: JSON.stringify(aiMinutes.actionItems),
        createdByName: actor.effectiveName,
      })
      .returning();

    await logActivity({
      organizationId: actor.organizationId,
      projectId: channel.projectId,
      eventType: 'meeting_minutes',
      title: `Notulen rapat disusun: ${saved.title}`,
      summary: `${aiMinutes.decisions.length} keputusan · ${aiMinutes.actionItems.length} tindak lanjut dari ${channel.name}.`,
      actorName: actor.effectiveName,
      sourceType: 'channel',
      sourceId: channel.id,
      sourceLabel: `NOTULEN-${saved.id}`,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Chat Grup',
      action: 'Penyusunan Notulen Rapat AI',
      actor,
      targetType: 'MeetingMinutes',
      targetLabel: `NOTULEN-${saved.id}`,
      detail: `Notulen kanal ${channel.name} disusun.`,
    });

    res.status(201).json({
      minute: {
        id: saved.id,
        channelId: saved.channelId,
        projectId: saved.projectId,
        title: saved.title,
        summary: saved.summary,
        decisions: aiMinutes.decisions,
        actionItems: aiMinutes.actionItems,
        createdByName: saved.createdByName,
        createdAt: saved.createdAt.toISOString(),
      },
    });
  } catch (error) {
    console.error('Meeting minutes error:', error);
    const msg = error instanceof Error ? error.message : 'Gagal menyusun Notulen Rapat AI.';
    res.status(502).json({ error: msg });
  }
});

// ============================================================================
// 15. PAPAN TUGAS KANBAN TERHUBUNG KE PROYEK & CHAT GRUP (#4)
// ============================================================================
apiRouter.get('/tasks', requireAuth, requirePermission('projects:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const permittedProjectIds = await getPermittedProjectIds(actor);
    const [rows, projs, mems, ags] = await Promise.all([
      db
        .select()
        .from(projectTasks)
        .where(eq(projectTasks.organizationId, actor.organizationId))
        .orderBy(desc(projectTasks.updatedAt)),
      db.select().from(projects).where(eq(projects.organizationId, actor.organizationId)),
      db.select().from(memberships).where(eq(memberships.organizationId, actor.organizationId)),
      db.select().from(agentProfiles).where(eq(agentProfiles.organizationId, actor.organizationId)),
    ]);

    const projMap = new Map(projs.map((p) => [p.id, p]));
    const memMap = new Map(mems.map((m) => [m.id, m]));
    const agentMap = new Map(ags.map((a) => [a.id, a]));

    const visible = rows.filter(
      (t) => !t.projectId || actor.effectiveIsOwner || !permittedProjectIds || permittedProjectIds.has(t.projectId),
    );

    res.json({
      tasks: visible.map((t) => {
        const linkedAgent = t.assignedAgentId ? agentMap.get(t.assignedAgentId) : null;
        return {
          ...t,
          projectCode: t.projectId ? projMap.get(t.projectId)?.code ?? null : null,
          projectName: t.projectId ? projMap.get(t.projectId)?.name ?? null : null,
          assignedAgentName: linkedAgent?.name ?? null,
          assigneeName: t.assigneeMemberId
            ? memMap.get(t.assigneeMemberId)?.fullName ?? 'Belum ditetapkan'
            : linkedAgent?.name ?? 'Belum ditetapkan',
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
        };
      }),
    });
  } catch (error) {
    sendServerError(res, 'GET /tasks', error);
  }
});

apiRouter.post('/tasks', requireAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    if (!hasPermission(actor, 'projects:write') && !hasPermission(actor, 'chat:write')) {
      res.status(403).json({ error: 'Anda tidak memiliki izin membuat tugas.' });
      return;
    }

    const {
      title,
      description = '',
      projectId = null,
      officeId,
      department = 'Lintas Divisi',
      assigneeMemberId = null,
      priority = 'Sedang',
      status = 'Baru',
      dueDate = null,
      sourceMessageId = null,
    } = req.body as {
      title?: string;
      description?: string;
      projectId?: number | null;
      officeId?: number | null;
      department?: string;
      assigneeMemberId?: number | null;
      priority?: 'Rendah' | 'Sedang' | 'Tinggi';
      status?: TaskStatus;
      dueDate?: string | null;
      sourceMessageId?: number | null;
    };

    if (!title?.trim()) {
      res.status(400).json({ error: 'Judul tugas wajib diisi.' });
      return;
    }
    const safeStatus: TaskStatus = ALL_TASK_STATUSES.includes(status) ? status : 'Baru';

    const parsedProjectId = projectId ? Number(projectId) : null;
    if (parsedProjectId !== null) {
      if (!Number.isInteger(parsedProjectId) || parsedProjectId <= 0) {
        res.status(400).json({ error: 'ID proyek tugas tidak valid.' });
        return;
      }
      const [projRow] = await db
        .select({ id: projects.id, code: projects.code })
        .from(projects)
        .where(and(eq(projects.id, parsedProjectId), eq(projects.organizationId, actor.organizationId)));
      if (!projRow) {
        res.status(404).json({ error: 'Proyek terkait tidak ditemukan.' });
        return;
      }
      const permittedProjects = await getPermittedProjectIds(actor);
      if (permittedProjects && !permittedProjects.has(projRow.id)) {
        await logAudit({
          organizationId: actor.organizationId,
          category: 'Keamanan',
          action: 'Akses Ditolak — Pembuatan Tugas Proyek',
          actor,
          targetType: 'Proyek',
          targetLabel: projRow.code,
          detail: `Percobaan membuat tugas pada proyek ${projRow.code} di luar wewenang ditolak.`,
        });
        res.status(403).json({ error: 'Akses ditolak. Anda tidak memiliki wewenang pada proyek tersebut.' });
        return;
      }
    }

    const parsedSourceMessageId = sourceMessageId ? Number(sourceMessageId) : null;
    if (parsedSourceMessageId !== null) {
      const [srcMsg] = await db
        .select()
        .from(messages)
        .where(and(eq(messages.id, parsedSourceMessageId), eq(messages.organizationId, actor.organizationId)));
      if (!srcMsg) {
        res.status(404).json({ error: 'Pesan sumber tugas tidak ditemukan.' });
        return;
      }
      const chAccess = await getChannelAccess(actor, srcMsg.channelId);
      if (!chAccess.isMember || srcMsg.isPrivate || srcMsg.isSensitive) {
        res.status(403).json({ error: 'Akses ditolak untuk mengonversi pesan privat/sensitif atau kanal di luar wewenang.' });
        return;
      }
    }

    const existing = await db
      .select({ id: projectTasks.id })
      .from(projectTasks)
      .where(eq(projectTasks.organizationId, actor.organizationId));
    const code = `TSK-${101 + existing.length}`;

    const [created] = await db
      .insert(projectTasks)
      .values({
        organizationId: actor.organizationId,
        officeId: officeId ? Number(officeId) : actor.officeId,
        projectId: parsedProjectId,
        code,
        title: title.trim(),
        description: description.trim(),
        department: department.trim() || actor.effectiveDepartment,
        assigneeMemberId: assigneeMemberId ? Number(assigneeMemberId) : actor.effectiveMemberId,
        status: safeStatus,
        priority: priority === 'Tinggi' || priority === 'Rendah' ? priority : 'Sedang',
        dueDate: dueDate?.trim() || null,
        sourceMessageId: parsedSourceMessageId,
        createdByName: actor.effectiveName,
      })
      .returning();

    await logActivity({
      organizationId: actor.organizationId,
      projectId: created.projectId,
      eventType: 'task_created',
      title: `Tugas baru ${code}: ${created.title}`,
      summary: parsedSourceMessageId
        ? `Dibuat dari pesan Chat Grup · Status ${safeStatus}`
        : `Prioritas ${created.priority} · Divisi ${created.department}`,
      actorName: actor.effectiveName,
      sourceType: 'task',
      sourceId: created.id,
      sourceLabel: code,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Tugas Kanban',
      action: 'Pembuatan Tugas',
      actor,
      targetType: 'ProjectTask',
      targetLabel: code,
      detail: `Tugas ${created.title} (${safeStatus}) dibuat.`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'task:updated',
      payload: { taskId: created.id, status: created.status },
    });

    res.status(201).json({ task: created });
  } catch (error) {
    sendServerError(res, 'POST /tasks', error);
  }
});

apiRouter.patch('/tasks/:id', requireAuth, requirePermission('projects:write'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const taskId = Number(req.params['id']);
    if (!Number.isInteger(taskId)) {
      res.status(400).json({ error: 'ID tugas tidak valid.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(projectTasks)
      .where(and(eq(projectTasks.id, taskId), eq(projectTasks.organizationId, actor.organizationId)));
    if (!existing) {
      res.status(404).json({ error: 'Tugas tidak ditemukan.' });
      return;
    }

    if (existing.projectId !== null) {
      const permittedProjects = await getPermittedProjectIds(actor);
      if (permittedProjects && !permittedProjects.has(existing.projectId)) {
        await logAudit({
          organizationId: actor.organizationId,
          category: 'Keamanan',
          action: 'Akses Ditolak — Ubah Tugas Kanban',
          actor,
          targetType: 'ProjectTask',
          targetLabel: existing.code,
          detail: `Percobaan mengubah tugas ${existing.code} pada proyek di luar wewenang ditolak.`,
        });
        res.status(403).json({
          error: 'Akses ditolak. Anda tidak memiliki wewenang mengubah tugas pada proyek ini.',
          code: 'TASK_ACCESS_DENIED',
        });
        return;
      }
    }

    const { status, title, description, assigneeMemberId, priority, dueDate } = req.body as {
      status?: TaskStatus;
      title?: string;
      description?: string;
      assigneeMemberId?: number | null;
      priority?: string;
      dueDate?: string | null;
    };

    if (status && !ALL_TASK_STATUSES.includes(status)) {
      res.status(400).json({ error: 'Status Kanban tidak valid.' });
      return;
    }

    if (assigneeMemberId !== undefined && assigneeMemberId !== null) {
      const [assigneeRow] = await db
        .select({ id: memberships.id })
        .from(memberships)
        .where(
          and(
            eq(memberships.id, Number(assigneeMemberId)),
            eq(memberships.organizationId, actor.organizationId),
          ),
        );
      if (!assigneeRow) {
        res.status(400).json({ error: 'Penerima tugas tidak ditemukan pada organisasi ini.' });
        return;
      }
    }

    const [updated] = await db
      .update(projectTasks)
      .set({
        ...(status ? { status } : {}),
        ...(title?.trim() ? { title: title.trim() } : {}),
        ...(typeof description === 'string' ? { description: description.trim() } : {}),
        ...(assigneeMemberId !== undefined
          ? { assigneeMemberId: assigneeMemberId ? Number(assigneeMemberId) : null }
          : {}),
        ...(priority ? { priority } : {}),
        ...(dueDate !== undefined ? { dueDate: dueDate?.trim() || null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(projectTasks.id, taskId))
      .returning();

    if (status && status !== existing.status) {
      await logActivity({
        organizationId: actor.organizationId,
        projectId: existing.projectId,
        eventType: 'task_status',
        title: `Tugas ${existing.code} berpindah: ${existing.status} → ${status}`,
        summary: updated.title,
        actorName: actor.effectiveName,
        sourceType: 'task',
        sourceId: updated.id,
        sourceLabel: existing.code,
      });
    }

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Tugas Kanban',
      action: 'Pembaruan Tugas',
      actor,
      targetType: 'ProjectTask',
      targetLabel: existing.code,
      detail: `Status: ${existing.status} → ${updated.status}; Judul: ${updated.title}`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'task:updated',
      payload: { taskId: updated.id, status: updated.status },
    });

    res.json({ task: updated });
  } catch (error) {
    sendServerError(res, 'PATCH /tasks/:id', error);
  }
});

apiRouter.delete('/tasks/:id', requireAuth, requirePermission('projects:write'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const taskId = Number(req.params['id']);
    if (!Number.isInteger(taskId)) {
      res.status(400).json({ error: 'ID tugas tidak valid.' });
      return;
    }
    const [existing] = await db
      .select()
      .from(projectTasks)
      .where(and(eq(projectTasks.id, taskId), eq(projectTasks.organizationId, actor.organizationId)));
    if (!existing) {
      res.status(404).json({ error: 'Tugas tidak ditemukan.' });
      return;
    }
    if (existing.projectId !== null) {
      const permittedProjects = await getPermittedProjectIds(actor);
      if (permittedProjects && !permittedProjects.has(existing.projectId)) {
        await logAudit({
          organizationId: actor.organizationId,
          category: 'Keamanan',
          action: 'Akses Ditolak — Hapus Tugas Kanban',
          actor,
          targetType: 'ProjectTask',
          targetLabel: existing.code,
          detail: `Percobaan menghapus tugas ${existing.code} pada proyek di luar wewenang ditolak.`,
        });
        res.status(403).json({ error: 'Anda tidak memiliki wewenang menghapus tugas pada proyek ini.' });
        return;
      }
    }
    await db.delete(projectTasks).where(eq(projectTasks.id, taskId));

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Tugas Kanban',
      action: 'Penghapusan Tugas',
      actor,
      targetType: 'ProjectTask',
      targetLabel: existing.code,
      detail: `Tugas ${existing.title} dihapus.`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'task:updated',
      payload: { deletedTaskId: taskId },
    });
    res.json({ ok: true });
  } catch (error) {
    sendServerError(res, 'DELETE /tasks/:id', error);
  }
});

// ============================================================================
// 16. TANYA-JAWAB CERDAS NEURAL NETWORK (#5)
// ============================================================================
apiRouter.post('/neural/ask', requireAuth, requirePermission('neural:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const { question } = req.body as { question?: string };
    if (!question?.trim() || question.trim().length < 3) {
      res.status(400).json({ error: 'Tuliskan pertanyaan minimal 3 karakter.' });
      return;
    }

    const permittedProjectIds = await getPermittedProjectIds(actor);
    const [knows, projs, iss, docs] = await Promise.all([
      db.select().from(knowledgeRecords).where(eq(knowledgeRecords.organizationId, actor.organizationId)),
      hasPermission(actor, 'projects:read')
        ? db.select().from(projects).where(eq(projects.organizationId, actor.organizationId))
        : Promise.resolve([]),
      hasPermission(actor, 'issues:read')
        ? db.select().from(issues).where(eq(issues.organizationId, actor.organizationId))
        : Promise.resolve([]),
      hasPermission(actor, 'documents:read')
        ? db.select().from(documents).where(eq(documents.organizationId, actor.organizationId))
        : Promise.resolve([]),
    ]);

    const contextNodes: NeuralQaContextNode[] = [];
    for (const k of knows) {
      if (!canReadKnowledgeScope(actor, k.accessScope, k.projectId, permittedProjectIds)) continue;
      if (k.verificationStatus === 'draft' && !actor.effectiveIsOwner) continue;
      contextNodes.push({
        nodeId: `knowledge-${k.id}`,
        sourceType: k.nodeType,
        code: k.code,
        title: k.title,
        content: [
          k.summary,
          k.causeText ? `Penyebab: ${k.causeText}` : '',
          k.stepsText ? `Langkah: ${k.stepsText}` : '',
          k.preventionText ? `Pencegahan: ${k.preventionText}` : '',
        ]
          .filter(Boolean)
          .join(' | '),
      });
    }

    for (const p of projs) {
      if (permittedProjectIds && !permittedProjectIds.has(p.id)) continue;
      contextNodes.push({
        nodeId: `project-${p.id}`,
        sourceType: 'Proyek',
        code: p.code,
        title: `${p.name} (${p.status})`,
        content: `${p.summary}${p.blockerNote ? ` | Hambatan: ${p.blockerNote}` : ''}${p.outcomeSummary ? ` | Hasil: ${p.outcomeSummary}` : ''}`,
      });
    }

    for (const i of iss.slice(0, 12)) {
      if (permittedProjectIds && !permittedProjectIds.has(i.projectId)) continue;
      contextNodes.push({
        nodeId: `issue-${i.id}`,
        sourceType: 'Isu',
        code: i.code,
        title: `${i.title} (${i.status} · ${i.severity})`,
        content: `${i.description}${i.resolutionSummary ? ` | Penyelesaian: ${i.resolutionSummary}` : ''}`,
      });
    }

    for (const d of docs.slice(0, 10)) {
      if (!canReadDocument(actor, d, permittedProjectIds)) continue;
      contextNodes.push({
        nodeId: `document-${d.id}`,
        sourceType: 'Dokumen',
        code: d.code,
        title: d.title,
        content: `${d.summary}\n${d.contentText.slice(0, 400)}`,
      });
    }

    const aiRes = await answerNeuralNetworkQuestion({
      question: question.trim(),
      callerName: actor.effectiveName,
      callerRole: actor.effectiveJobRoleName,
      nodes: contextNodes.slice(0, 24),
    });

    const nodeByCode = new Map(contextNodes.map((n) => [n.code.toUpperCase(), n]));
    const citations = aiRes.citedCodes
      .map((code) => nodeByCode.get(code.trim().toUpperCase()))
      .filter((n): n is NeuralQaContextNode => Boolean(n))
      .map((n) => ({
        nodeId: n.nodeId.startsWith('knowledge-') ? n.nodeId : undefined,
        sourceType: n.sourceType,
        code: n.code,
        title: n.title,
      }));

    res.json({
      answer: aiRes.answer,
      confidenceNote: aiRes.confidenceNote,
      citations,
    });
  } catch (error) {
    console.error('Neural Q&A error:', error);
    const msg = error instanceof Error ? error.message : 'Gagal menanyakan Neural Network AI.';
    res.status(502).json({ error: msg });
  }
});

// ============================================================================
// 17. PREFERENSI TEMA & TATA LETAK STUDIO 3D (#9)
// ============================================================================
apiRouter.get('/studio/preferences', requireAuth, requirePermission('office:read'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const officeId =
      typeof req.query['officeId'] === 'string' && Number.isInteger(Number(req.query['officeId']))
        ? Number(req.query['officeId'])
        : actor.officeId;
    const [row] = await db
      .select()
      .from(studioPreferences)
      .where(
        and(eq(studioPreferences.organizationId, actor.organizationId), eq(studioPreferences.officeId, officeId)),
      );

    res.json({
      preferences: {
        officeId,
        themePreset: row?.themePreset ?? 'Ungu Muda & Abu',
        wallHex: row?.wallHex ?? '#C8BDD8',
        floorHex: row?.floorHex ?? '#D2D5DA',
        backdropHex: row?.backdropHex ?? '#090B10',
        brightness: row ? Number(row.brightness) || 0.82 : 0.82,
        updatedByName: row?.updatedByName ?? 'Owner',
        updatedAt: row?.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    sendServerError(res, 'GET /studio/preferences', error);
  }
});

apiRouter.put('/studio/preferences', requireAuth, requirePermission('settings:manage'), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const { officeId, themePreset, wallHex, floorHex, backdropHex, brightness } = req.body as {
      officeId?: number;
      themePreset?: string;
      wallHex?: string;
      floorHex?: string;
      backdropHex?: string;
      brightness?: number;
    };

    const targetOfficeId = officeId && Number.isInteger(Number(officeId)) ? Number(officeId) : actor.officeId;
    const [officeRow] = await db
      .select({ id: offices.id })
      .from(offices)
      .where(and(eq(offices.id, targetOfficeId), eq(offices.organizationId, actor.organizationId)));
    if (!officeRow) {
      res.status(404).json({ error: 'Kantor tujuan tidak ditemukan.' });
      return;
    }

    const safeHex = (val: string | undefined, fallback: string) =>
      val && /^#[0-9A-Fa-f]{6}$/.test(val.trim()) ? val.trim().toUpperCase() : fallback;
    const safeBrightness =
      typeof brightness === 'number' && brightness >= 0.5 && brightness <= 1.25
        ? brightness.toFixed(2)
        : '0.82';

    const payload = {
      themePreset: themePreset?.trim() || 'Kustom Studio',
      wallHex: safeHex(wallHex, '#C8BDD8'),
      floorHex: safeHex(floorHex, '#D2D5DA'),
      backdropHex: safeHex(backdropHex, '#090B10'),
      brightness: safeBrightness,
      updatedByName: actor.effectiveName,
      updatedAt: new Date(),
    };

    const [existing] = await db
      .select()
      .from(studioPreferences)
      .where(
        and(
          eq(studioPreferences.organizationId, actor.organizationId),
          eq(studioPreferences.officeId, targetOfficeId),
        ),
      );

    const [saved] = existing
      ? await db
          .update(studioPreferences)
          .set(payload)
          .where(eq(studioPreferences.id, existing.id))
          .returning()
      : await db
          .insert(studioPreferences)
          .values({
            organizationId: actor.organizationId,
            officeId: targetOfficeId,
            ...payload,
          })
          .returning();

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Studio 3D',
      action: 'Pembaruan Preferensi Tema Studio',
      actor,
      targetType: 'StudioPreferences',
      targetLabel: `Office #${targetOfficeId}`,
      detail: `Tema ${saved.themePreset} (wall=${saved.wallHex}, floor=${saved.floorHex}, brightness=${saved.brightness}).`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'studio:updated',
      payload: {
        officeId: targetOfficeId,
        preferences: {
          officeId: targetOfficeId,
          themePreset: saved.themePreset,
          wallHex: saved.wallHex,
          floorHex: saved.floorHex,
          backdropHex: saved.backdropHex,
          brightness: Number(saved.brightness) || 0.82,
        },
      },
    });

    res.json({
      preferences: {
        officeId: targetOfficeId,
        themePreset: saved.themePreset,
        wallHex: saved.wallHex,
        floorHex: saved.floorHex,
        backdropHex: saved.backdropHex,
        brightness: Number(saved.brightness) || 0.82,
        updatedByName: saved.updatedByName,
        updatedAt: saved.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    sendServerError(res, 'PUT /studio/preferences', error);
  }
});

// ============================================================================
// 18. MATRIKS IZIN AKSES SATU LAYAR (#8)
// ============================================================================
apiRouter.patch('/permissions/matrix', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const { updates } = req.body as {
      updates?: Array<{ memberId: number; permissions: string[] }>;
    };
    if (!Array.isArray(updates) || updates.length === 0) {
      res.status(400).json({ error: 'Daftar pembaruan matriks izin wajib diisi.' });
      return;
    }

    let updatedCount = 0;
    for (const item of updates) {
      if (!Number.isInteger(item.memberId) || !Array.isArray(item.permissions)) continue;
      const [m] = await db
        .select()
        .from(memberships)
        .where(and(eq(memberships.id, item.memberId), eq(memberships.organizationId, actor.organizationId)));
      if (!m || m.isOwner) continue;
      await db
        .update(memberships)
        .set({ permissionsJson: JSON.stringify(item.permissions.map(String)) })
        .where(eq(memberships.id, m.id));
      updatedCount += 1;
    }

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Otorisasi & Izin',
      action: 'Pembaruan Matriks Izin Satu Layar',
      actor,
      targetType: 'PermissionMatrix',
      targetLabel: `${updatedCount} karyawan diperbarui`,
      detail: `Owner memperbarui matriks izin akses deny-by-default untuk ${updatedCount} karyawan sekaligus.`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'member:updated',
      payload: { matrixUpdated: updatedCount },
    });

    res.json({ ok: true, updatedCount });
  } catch (error) {
    sendServerError(res, 'PATCH /permissions/matrix', error);
  }
});

// ============================================================================
// 19. AKTIVASI CABANG MULTI-GEDUNG (#10)
// ============================================================================
apiRouter.patch('/branches/:id/activate', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const branchId = Number(req.params['id']);
    if (!Number.isInteger(branchId)) {
      res.status(400).json({ error: 'ID cabang tidak valid.' });
      return;
    }

    const [branch] = await db
      .select()
      .from(branches)
      .where(and(eq(branches.id, branchId), eq(branches.organizationId, actor.organizationId)));
    if (!branch) {
      res.status(404).json({ error: 'Cabang tidak ditemukan.' });
      return;
    }

    if (branch.activatedOfficeId && branch.status === 'Aktif') {
      const [existingOffice] = await db.select().from(offices).where(eq(offices.id, branch.activatedOfficeId));
      res.json({ branch, office: existingOffice });
      return;
    }

    const [newOffice] = await db
      .insert(offices)
      .values({
        organizationId: actor.organizationId,
        code: branch.branchCode,
        name: branch.name,
        city: branch.city,
        country: branch.country,
        address: branch.address || `${branch.city}, ${branch.country}`,
        isHeadquarters: false,
      })
      .returning();

    const [updatedBranch] = await db
      .update(branches)
      .set({
        status: 'Aktif',
        activatedOfficeId: newOffice.id,
      })
      .where(eq(branches.id, branch.id))
      .returning();

    // Create dedicated general chat channel for the newly activated branch
    const [branchChannel] = await db
      .insert(channels)
      .values({
        organizationId: actor.organizationId,
        officeId: newOffice.id,
        slug: `cabang-${branch.branchCode.toLowerCase()}`,
        name: `Umum · ${branch.name}`,
        channelType: 'general',
        department: 'Operasional Cabang',
        description: `Kanal koordinasi resmi untuk operasional gedung ${branch.name} (${branch.city}).`,
        isPrivate: false,
      })
      .returning();

    const memberIdsToEnroll = new Set<number>([actor.effectiveMemberId]);
    if (branch.picMemberId) memberIdsToEnroll.add(branch.picMemberId);
    for (const mid of memberIdsToEnroll) {
      await db.insert(channelMembers).values({
        organizationId: actor.organizationId,
        channelId: branchChannel.id,
        memberId: mid,
        canWrite: true,
      });
    }

    await db.insert(messages).values({
      organizationId: actor.organizationId,
      channelId: branchChannel.id,
      senderMemberId: actor.effectiveMemberId,
      senderName: actor.effectiveName,
      senderRoleLabel: 'Owner · Office Pusat',
      content: `Gedung operasional ${branch.name} (${branch.city}) resmi diaktifkan. Studio 3D cabang dan kanal koordinasi ini kini siap digunakan.`,
    });

    await logActivity({
      organizationId: actor.organizationId,
      eventType: 'branch_activated',
      title: `Operasional cabang diaktifkan: ${branch.name}`,
      summary: `Studio 3D dan kanal koordinasi untuk ${branch.city}, ${branch.country} kini aktif.`,
      actorName: actor.effectiveName,
      sourceType: 'branch',
      sourceId: branch.id,
      sourceLabel: branch.branchCode,
    });

    await logAudit({
      organizationId: actor.organizationId,
      category: 'Organisasi',
      action: 'Aktivasi Operasional Gedung Cabang',
      actor,
      targetType: 'Branch',
      targetLabel: `${branch.name} (${branch.branchCode})`,
      detail: `Gedung operasional #${newOffice.id} diaktifkan dan terhubung ke Dashboard Owner.`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'branch:updated',
      payload: { branch: updatedBranch, office: newOffice },
    });

    res.json({ branch: updatedBranch, office: newOffice, channel: branchChannel });
  } catch (error) {
    sendServerError(res, 'PATCH /branches/:id/activate', error);
  }
});

// ============================================================================
// 13. AUTONOMOUS MULTI-AGENT WORKFORCE (/api/autonomous/*)
// ============================================================================
apiRouter.use('/autonomous', autonomousRouter);


