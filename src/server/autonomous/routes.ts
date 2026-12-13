import { Router } from 'express';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agentApprovals,
  agentMemories,
  agentProfiles,
  aiUsageLogs,
  autonomousAgentRuns,
  autonomousCommands,
  autonomousControlState,
  autonomousTasks,
  autonomousTaskTransitions,
  channelMembers,
  channels,
  jobRoles,
  knowledgeEmbeddings,
  memberships,
  messages,
  projectMembers,
  projects,
  supervisionLogs,
  taskHandoffs,
} from '../../db/schema.ts';
import {
  hasPermission,
  requireAuth,
  requireOwner,
  requirePermission,
  safeJsonArray,
  type AuthRequest,
} from '../../middleware/auth.ts';
import { broadcastToOrganization, getOnlineMemberIds } from '../realtime.ts';
import type {
  AutonomousAgentMonitorItem,
  AutonomousAgentRunItem,
  AutonomousCommandItem,
  AutonomousHandoffItem,
  AutonomousOverviewPayload,
  AutonomousTaskItem,
  AutonomousTaskStatus,
  HandoffStatus,
  LiveAgentState,
  SupervisionPhase,
} from '../../shared/types.ts';
import { recordActivity, recordAudit } from './auditService.ts';
import { setAgentLiveState } from './agentRuntime.ts';
import { postAgentChatMessage } from './collaborationService.ts';
import {
  canActorReadScope,
  indexMemoryEmbedding,
  semanticSearchKnowledge,
} from './knowledgeService.ts';
import { ensureAutonomousRoster, submitOwnerCommand } from './orchestrator.ts';
import {
  getWorkforceEngineStats,
  isSupervisionWorkerActive,
  runSupervisionCycle,
  triggerSupervisionSoon,
} from './supervisionEngine.ts';
import {
  getOrCreateControlState,
  parseNumberArray,
  priorityToScore,
  reconcileCommandStatus,
  recoverStaleLocks,
  transitionTaskStatus,
} from './taskQueue.ts';

export const autonomousRouter = Router();

autonomousRouter.use(requireAuth);

export async function executeEmergencyStop(
  organizationId: number,
  actorName: string,
  reason: string,
): Promise<{ resetTasksCount: number; interruptedRunsCount: number; resetAgentsCount: number }> {
  await getOrCreateControlState(organizationId);
  const stopReason = reason || 'Diaktifkan oleh Owner melalui Command Center.';

  await db
    .update(autonomousControlState)
    .set({
      isPaused: true,
      emergencyStopped: true,
      emergencyReason: stopReason,
      updatedByName: actorName,
      updatedAt: new Date(),
    })
    .where(eq(autonomousControlState.organizationId, organizationId));

  const activeTasks = await db
    .select()
    .from(autonomousTasks)
    .where(
      and(
        eq(autonomousTasks.organizationId, organizationId),
        inArray(autonomousTasks.status, ['ACCEPTED', 'IN_PROGRESS']),
      ),
    );

  for (const t of activeTasks) {
    await transitionTaskStatus({
      organizationId,
      taskId: t.id,
      toStatus: 'ASSIGNED',
      reason: `Dihentikan oleh Emergency Stop (${actorName}) dan dikembalikan ke antrean ASSIGNED agar dapat dilanjutkan saat Resume.`,
      actorType: 'owner',
      actorName,
      extraFields: {
        lockedBy: null,
        lockedAt: null,
        lockToken: null,
        leaseExpiresAt: null,
        nextRetryAt: null,
      },
    });
  }

  // Clear any residual locks on other tasks
  await db
    .update(autonomousTasks)
    .set({
      lockedBy: null,
      lockedAt: null,
      lockToken: null,
      leaseExpiresAt: null,
      nextRetryAt: null,
      updatedAt: new Date(),
    })
    .where(eq(autonomousTasks.organizationId, organizationId));

  const interruptedRuns = await db
    .update(autonomousAgentRuns)
    .set({
      status: 'INTERRUPTED',
      errorText: `Dihentikan oleh Emergency Stop (${actorName}): ${stopReason}`,
      completedAt: new Date(),
    })
    .where(
      and(
        eq(autonomousAgentRuns.organizationId, organizationId),
        eq(autonomousAgentRuns.status, 'RUNNING'),
      ),
    )
    .returning({ id: autonomousAgentRuns.id });

  const busyAgents = await db
    .select()
    .from(agentProfiles)
    .where(
      and(
        eq(agentProfiles.organizationId, organizationId),
        ne(agentProfiles.liveState, 'Idle'),
      ),
    );

  for (const ag of busyAgents) {
    await setAgentLiveState(
      organizationId,
      ag.id,
      'Idle',
      'Siaga — dihentikan sementara oleh Emergency Stop Owner',
      null,
    );
  }

  return {
    resetTasksCount: activeTasks.length,
    interruptedRunsCount: interruptedRuns.length,
    resetAgentsCount: busyAgents.length,
  };
}

export async function executeResumeControl(
  organizationId: number,
  actorName: string,
): Promise<{ recoveredTasksCount: number }> {
  await getOrCreateControlState(organizationId);
  await db
    .update(autonomousControlState)
    .set({
      isPaused: false,
      emergencyStopped: false,
      emergencyReason: null,
      updatedByName: actorName,
      updatedAt: new Date(),
    })
    .where(eq(autonomousControlState.organizationId, organizationId));

  // Safety-net recovery for any orphaned ACCEPTED/IN_PROGRESS tasks
  const recoveredTasksCount = await recoverStaleLocks('owner-resume', {
    recoverOtherWorkers: true,
  });

  triggerSupervisionSoon();
  return { recoveredTasksCount };
}

export async function handleApprovalDecisionSideEffect(params: {
  organizationId: number;
  approvalId: number;
  approved: boolean;
  reviewerName: string;
  decisionNote?: string | null;
}) {
  const linkedTasks = await db
    .select()
    .from(autonomousTasks)
    .where(
      and(
        eq(autonomousTasks.organizationId, params.organizationId),
        eq(autonomousTasks.approvalId, params.approvalId),
      ),
    );

  for (const task of linkedTasks) {
    if (task.status !== 'NEEDS_APPROVAL') continue;

    if (params.approved) {
      await transitionTaskStatus({
        organizationId: params.organizationId,
        taskId: task.id,
        toStatus: 'ASSIGNED',
        reason: `Disetujui Owner (${params.reviewerName}): ${params.decisionNote || 'Melanjutkan eksekusi tugas sensitif.'}`,
        actorType: 'owner',
        actorName: params.reviewerName,
        extraFields: {
          lockedBy: null,
          lockedAt: null,
          lockToken: null,
          leaseExpiresAt: null,
          nextRetryAt: null,
        },
      });

      const nextCmdStatus = await reconcileCommandStatus(
        params.organizationId,
        task.commandId,
        params.reviewerName,
      );

      if (task.channelId) {
        await postAgentChatMessage({
          organizationId: params.organizationId,
          channelId: task.channelId,
          projectId: task.projectId,
          autonomousTaskId: task.id,
          senderName: params.reviewerName,
          senderRoleLabel: 'Owner',
          messageType: 'notification',
          content: `✅ **Persetujuan Owner Diberikan** untuk [${task.code}] *${task.title}*. Tugas dilanjutkan otomatis oleh sistem.`,
        });
      }

      if (nextCmdStatus === 'RUNNING') {
        triggerSupervisionSoon();
      }
    } else {
      await transitionTaskStatus({
        organizationId: params.organizationId,
        taskId: task.id,
        toStatus: 'CANCELLED',
        reason: `Ditolak Owner (${params.reviewerName}): ${params.decisionNote || 'Tindakan sensitif tidak diizinkan.'}`,
        actorType: 'owner',
        actorName: params.reviewerName,
        extraFields: {
          lockedBy: null,
          lockedAt: null,
          lockToken: null,
          leaseExpiresAt: null,
          nextRetryAt: null,
        },
      });

      if (task.assignedAgentId) {
        await setAgentLiveState(
          params.organizationId,
          task.assignedAgentId,
          'Idle',
          `Siaga — tugas [${task.code}] ditolak Owner`,
          null,
        );
      }

      const nextCmdStatus = await reconcileCommandStatus(
        params.organizationId,
        task.commandId,
        params.reviewerName,
        task.code,
      );

      if (task.channelId) {
        await postAgentChatMessage({
          organizationId: params.organizationId,
          channelId: task.channelId,
          projectId: task.projectId,
          autonomousTaskId: task.id,
          senderName: params.reviewerName,
          senderRoleLabel: 'Owner',
          messageType: 'system',
          content: `⛔ **Persetujuan Ditolak Owner** untuk [${task.code}] *${task.title}*. Status perintah direkonsiliasi ke **${nextCmdStatus ?? 'CANCELLED'}**. Catatan: ${params.decisionNote || 'Tidak diizinkan.'}`,
        });
      }

      if (nextCmdStatus === 'RUNNING') {
        triggerSupervisionSoon();
      }
    }

    await indexMemoryEmbedding({
      organizationId: params.organizationId,
      entityType: 'approval',
      entityId: params.approvalId,
      code: `APR-${params.approvalId}`,
      title: `Keputusan Persetujuan ${task.code}: ${params.approved ? 'Disetujui' : 'Ditolak'}`,
      contentText: `Tugas: ${task.title}\nKeputusan: ${params.approved ? 'Disetujui' : 'Ditolak'}\nReviewer: ${params.reviewerName}\nCatatan: ${params.decisionNote || '-'}`,
      accessScope: task.projectId ? `project:${task.projectId}` : 'office_pusat',
      verificationStatus: 'verified',
      sourceRef: `Approval #${params.approvalId}`,
      ownerName: params.reviewerName,
    });
  }
}

autonomousRouter.get(
  '/overview',
  requirePermission('dashboard:read'),
  async (req: AuthRequest, res) => {
    try {
      const actor = req.actor!;
      const orgId = actor.organizationId;

      await ensureAutonomousRoster(orgId);
      const control = await getOrCreateControlState(orgId);

      const [
        cmdRows,
        taskRows,
        transitionRows,
        handoffRows,
        agentRows,
        memoryRows,
        memberRows,
        roleRows,
        projectRows,
        channelRows,
        approvalRows,
        supervisionRows,
        msgRows,
        usageRows,
        neuralRows,
        agentRunRows,
      ] = await Promise.all([
        db
          .select()
          .from(autonomousCommands)
          .where(eq(autonomousCommands.organizationId, orgId))
          .orderBy(desc(autonomousCommands.createdAt))
          .limit(20),
        db
          .select()
          .from(autonomousTasks)
          .where(eq(autonomousTasks.organizationId, orgId))
          .orderBy(desc(autonomousTasks.id))
          .limit(120),
        db
          .select()
          .from(autonomousTaskTransitions)
          .where(eq(autonomousTaskTransitions.organizationId, orgId))
          .orderBy(desc(autonomousTaskTransitions.createdAt))
          .limit(250),
        db
          .select()
          .from(taskHandoffs)
          .where(eq(taskHandoffs.organizationId, orgId))
          .orderBy(desc(taskHandoffs.createdAt))
          .limit(60),
        db
          .select()
          .from(agentProfiles)
          .where(eq(agentProfiles.organizationId, orgId)),
        db
          .select()
          .from(agentMemories)
          .where(eq(agentMemories.organizationId, orgId))
          .orderBy(desc(agentMemories.createdAt))
          .limit(80),
        db.select().from(memberships).where(eq(memberships.organizationId, orgId)),
        db.select().from(jobRoles).where(eq(jobRoles.organizationId, orgId)),
        db.select().from(projects).where(eq(projects.organizationId, orgId)),
        db.select().from(channels).where(eq(channels.organizationId, orgId)),
        db
          .select()
          .from(agentApprovals)
          .where(
            and(
              eq(agentApprovals.organizationId, orgId),
              eq(agentApprovals.status, 'Menunggu'),
            ),
          )
          .orderBy(desc(agentApprovals.createdAt))
          .limit(30),
        db
          .select()
          .from(supervisionLogs)
          .where(eq(supervisionLogs.organizationId, orgId))
          .orderBy(desc(supervisionLogs.createdAt))
          .limit(40),
        db
          .select()
          .from(messages)
          .where(and(eq(messages.organizationId, orgId), eq(messages.isPrivate, false)))
          .orderBy(desc(messages.createdAt))
          .limit(30),
        db
          .select()
          .from(aiUsageLogs)
          .where(eq(aiUsageLogs.organizationId, orgId))
          .orderBy(desc(aiUsageLogs.createdAt))
          .limit(120),
        db
          .select()
          .from(knowledgeEmbeddings)
          .where(eq(knowledgeEmbeddings.organizationId, orgId))
          .orderBy(desc(knowledgeEmbeddings.updatedAt))
          .limit(25),
        db
          .select()
          .from(autonomousAgentRuns)
          .where(eq(autonomousAgentRuns.organizationId, orgId))
          .orderBy(desc(autonomousAgentRuns.createdAt))
          .limit(40),
      ]);

      // Deny-by-default scoping for non-Owner actors on /api/autonomous/overview
      let permittedProjectIds: Set<number> | null = null;
      let permittedChannelIds: Set<number> | null = null;
      if (!actor.effectiveIsOwner) {
        const [pmRows, cmRows] = await Promise.all([
          db
            .select({ projectId: projectMembers.projectId })
            .from(projectMembers)
            .where(
              and(
                eq(projectMembers.organizationId, orgId),
                eq(projectMembers.memberId, actor.effectiveMemberId),
              ),
            ),
          db
            .select({ channelId: channelMembers.channelId })
            .from(channelMembers)
            .where(
              and(
                eq(channelMembers.organizationId, orgId),
                eq(channelMembers.memberId, actor.effectiveMemberId),
              ),
            ),
        ]);
        permittedProjectIds = new Set<number>(pmRows.map((r) => r.projectId));
        projectRows
          .filter((p) => p.ownerMemberId === actor.effectiveMemberId)
          .forEach((p) => permittedProjectIds!.add(p.id));
        permittedChannelIds = new Set<number>(cmRows.map((r) => r.channelId));
      }

      const canReadProjects = actor.effectiveIsOwner || hasPermission(actor, 'projects:read');
      const canReadApprovals = actor.effectiveIsOwner || hasPermission(actor, 'agents:approve');
      const canReadAudit = actor.effectiveIsOwner || hasPermission(actor, 'audit:read');
      const canReadChat = actor.effectiveIsOwner || hasPermission(actor, 'chat:read');
      const canReadNeural = actor.effectiveIsOwner || hasPermission(actor, 'neural:read');

      const scopedCmdRows = cmdRows.filter((c) => {
        if (actor.effectiveIsOwner) return true;
        if (!canReadProjects) return false;
        if (c.projectId !== null && permittedProjectIds && !permittedProjectIds.has(c.projectId)) {
          return false;
        }
        return true;
      });
      const visibleCmdIds = new Set(scopedCmdRows.map((c) => c.id));
      const scopedTaskRows = taskRows.filter(
        (t) => actor.effectiveIsOwner || visibleCmdIds.has(t.commandId),
      );
      const scopedHandoffRows = handoffRows.filter(
        (h) => actor.effectiveIsOwner || visibleCmdIds.has(h.commandId),
      );
      const scopedAgentRunRows = agentRunRows.filter(
        (r) => actor.effectiveIsOwner || visibleCmdIds.has(r.commandId),
      );
      const scopedApprovalRows = canReadApprovals ? approvalRows : [];
      const scopedUsageRows = canReadAudit ? usageRows : [];
      const scopedSupervisionRows = supervisionRows.filter(
        (s) => actor.effectiveIsOwner || (s.commandId !== null && visibleCmdIds.has(s.commandId)),
      );

      const agentMap = new Map(agentRows.map((a) => [a.id, a]));
      const roleMap = new Map(roleRows.map((r) => [r.id, r]));
      const projectMap = new Map(projectRows.map((p) => [p.id, p]));
      const channelMap = new Map(channelRows.map((c) => [c.id, c]));
      const taskMap = new Map(scopedTaskRows.map((t) => [t.id, t]));

      const scopedMsgRows = canReadChat
        ? msgRows.filter((m) => {
            if (actor.effectiveIsOwner) return true;
            if (m.isPrivate || m.isSensitive) return false;
            const ch = channelMap.get(m.channelId);
            if (!ch) return false;
            if (permittedChannelIds && !permittedChannelIds.has(m.channelId)) return false;
            return !ch.isPrivate;
          })
        : [];

      const scopedNeuralRows = canReadNeural
        ? neuralRows.filter((n) => canActorReadScope(actor, n.accessScope, permittedProjectIds))
        : [];

      const transitionsByTask = new Map<number, AutonomousTaskItem['transitions']>();
      for (const tr of transitionRows) {
        const list = transitionsByTask.get(tr.taskId) ?? [];
        list.push({
          id: tr.id,
          taskId: tr.taskId,
          fromStatus: tr.fromStatus,
          toStatus: tr.toStatus,
          reason: tr.reason,
          actorType: tr.actorType,
          actorName: tr.actorName,
          createdAt: tr.createdAt.toISOString(),
        });
        transitionsByTask.set(tr.taskId, list);
      }

      const nowMs = Date.now();
      const formattedTasks: AutonomousTaskItem[] = scopedTaskRows.map((t) => {
        const ag = t.assignedAgentId ? agentMap.get(t.assignedAgentId) : undefined;
        let artifacts: AutonomousTaskItem['outputArtifacts'] = [];
        try {
          const parsed = JSON.parse(t.outputArtifactsJson);
          if (Array.isArray(parsed)) artifacts = parsed;
        } catch {
          artifacts = [];
        }
        let checkpointStage: string | null = null;
        try {
          const cp = JSON.parse(t.checkpointJson) as { stage?: string };
          checkpointStage = cp.stage ?? null;
        } catch {
          checkpointStage = null;
        }
        const isTerminal = t.status === 'COMPLETED' || t.status === 'CANCELLED';
        const isOverdue = Boolean(!isTerminal && t.deadlineAt && t.deadlineAt.getTime() < nowMs);
        return {
          id: t.id,
          commandId: t.commandId,
          projectId: t.projectId,
          channelId: t.channelId,
          code: t.code,
          title: t.title,
          description: t.description,
          instructions: t.instructions,
          acceptanceCriteria: t.acceptanceCriteria,
          expectedOutput: t.expectedOutput,
          assignedAgentId: t.assignedAgentId,
          assignedAgentName: ag?.name ?? 'Belum ditugaskan',
          assignedAgentRole: ag?.roleTitle ?? '-',
          assignedAgentDepartment: ag?.department ?? 'Operasional',
          assignedMemberId: t.assignedMemberId,
          dependsOnTaskIds: parseNumberArray(t.dependsOnTaskIdsJson),
          status: t.status as AutonomousTaskStatus,
          priority: t.priority,
          priorityScore: t.priorityScore ?? priorityToScore(t.priority),
          autonomyLevel: ([1, 2, 3].includes(t.autonomyLevel) ? t.autonomyLevel : 1) as 1 | 2 | 3,
          workPlan: t.workPlan,
          outputText: t.outputText,
          outputArtifacts: artifacts,
          checkpointStage,
          verificationNotes: t.verificationNotes,
          verifiedByCoordinator: t.verifiedByCoordinator,
          retryCount: t.retryCount,
          maxRetries: t.maxRetries,
          nextRetryAt: t.nextRetryAt ? t.nextRetryAt.toISOString() : null,
          executionAttempt: t.executionAttempt ?? 0,
          leaseExpiresAt: t.leaseExpiresAt ? t.leaseExpiresAt.toISOString() : null,
          startedAt: t.startedAt ? t.startedAt.toISOString() : null,
          completedAt: t.completedAt ? t.completedAt.toISOString() : null,
          totalDurationMs: t.totalDurationMs ?? 0,
          isOverdue,
          delegationDepth: t.delegationDepth,
          timeoutMs: t.timeoutMs,
          deadLetterReason: t.deadLetterReason,
          requiresApproval: t.requiresApproval,
          approvalId: t.approvalId,
          deadlineAt: t.deadlineAt ? t.deadlineAt.toISOString() : null,
          lastError: t.lastError,
          transitions: (transitionsByTask.get(t.id) ?? []).reverse(),
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
        };
      });

      const tasksByCommand = new Map<number, AutonomousTaskItem[]>();
      for (const ft of formattedTasks) {
        const arr = tasksByCommand.get(ft.commandId) ?? [];
        arr.push(ft);
        tasksByCommand.set(ft.commandId, arr);
      }

      const commands: AutonomousCommandItem[] = scopedCmdRows.map((c) => {
        const cTasks = (tasksByCommand.get(c.id) ?? []).sort((a, b) => a.id - b.id);
        const total = cTasks.length;
        const completed = cTasks.filter((t) => t.status === 'COMPLETED').length;
        const blocked = cTasks.filter((t) => t.status === 'BLOCKED' || t.status === 'FAILED').length;
        const needsApproval = cTasks.filter((t) => t.status === 'NEEDS_APPROVAL').length;
        const proj = c.projectId ? projectMap.get(c.projectId) : undefined;
        const ch = c.channelId ? channelMap.get(c.channelId) : undefined;

        return {
          id: c.id,
          code: c.code,
          projectId: c.projectId,
          projectCode: proj?.code ?? null,
          projectName: proj?.name ?? null,
          channelId: c.channelId,
          channelName: ch?.name ?? null,
          commandText: c.commandText,
          objective: c.objective,
          priority: c.priority as AutonomousCommandItem['priority'],
          status: c.status as AutonomousCommandItem['status'],
          acceptanceCriteria: safeJsonArray(c.acceptanceCriteriaJson),
          planSummary: c.planSummary,
          completionReport: c.completionReport,
          maxBudgetUsd: Number(c.maxBudgetUsd) || 0.5,
          spentCostUsd: Number(c.spentCostUsd) || 0,
          maxSteps: c.maxSteps,
          currentSteps: c.currentSteps,
          createdByName: c.createdByName,
          progressPct: total > 0 ? Math.round((completed / total) * 100) : 0,
          totalTasks: total,
          completedTasks: completed,
          blockedTasks: blocked,
          needsApprovalTasks: needsApproval,
          tasks: cTasks,
          startedAt: c.startedAt.toISOString(),
          completedAt: c.completedAt ? c.completedAt.toISOString() : null,
          createdAt: c.createdAt.toISOString(),
          updatedAt: c.updatedAt.toISOString(),
        };
      });

      const handoffs: AutonomousHandoffItem[] = scopedHandoffRows.map((h) => ({
        id: h.id,
        commandId: h.commandId,
        projectId: h.projectId,
        sourceTaskId: h.sourceTaskId,
        sourceTaskCode: taskMap.get(h.sourceTaskId)?.code ?? `TSK-${h.sourceTaskId}`,
        targetTaskId: h.targetTaskId,
        targetTaskCode: h.targetTaskId ? (taskMap.get(h.targetTaskId)?.code ?? null) : null,
        fromAgentId: h.fromAgentId,
        fromAgentName: agentMap.get(h.fromAgentId)?.name ?? `Agen #${h.fromAgentId}`,
        toAgentId: h.toAgentId,
        toAgentName: agentMap.get(h.toAgentId)?.name ?? `Agen #${h.toAgentId}`,
        objective: h.objective,
        instructions: h.instructions,
        contextSummary: h.contextSummary,
        sourceRefs: safeJsonArray(h.sourceRefsJson),
        expectedOutput: h.expectedOutput,
        deadlineAt: h.deadlineAt ? h.deadlineAt.toISOString() : null,
        status: h.status as HandoffStatus,
        responseNote: h.responseNote,
        rejectionReason: h.rejectionReason,
        chain: parseNumberArray(h.chainJson),
        createdAt: h.createdAt.toISOString(),
        updatedAt: h.updatedAt.toISOString(),
      }));

      const agentRuns: AutonomousAgentRunItem[] = scopedAgentRunRows.map((r) => ({
        id: r.id,
        commandId: r.commandId,
        taskId: r.taskId,
        taskCode: taskMap.get(r.taskId)?.code ?? `TSK-${r.taskId}`,
        projectId: r.projectId,
        agentId: r.agentId,
        agentName: r.agentName,
        model: r.model,
        inputSummary: r.inputSummary,
        toolCalls: safeJsonArray(r.toolCallsJson),
        outputSummary: r.outputSummary,
        sources: safeJsonArray(r.sourcesJson),
        status: r.status,
        errorText: r.errorText,
        promptTokens: r.promptTokens,
        completionTokens: r.completionTokens,
        totalTokens: r.totalTokens,
        estimatedCostUsd: r.estimatedCostUsd,
        durationMs: r.durationMs,
        createdAt: r.createdAt.toISOString(),
        completedAt: r.completedAt ? r.completedAt.toISOString() : null,
      }));

      const agents: AutonomousAgentMonitorItem[] = agentRows.map((a) => {
        const activeCount = formattedTasks.filter(
          (t) =>
            t.assignedAgentId === a.id &&
            ['ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'REVIEW'].includes(t.status),
        ).length;
        const executingCount = formattedTasks.filter(
          (t) =>
            t.assignedAgentId === a.id &&
            ['ACCEPTED', 'IN_PROGRESS'].includes(t.status),
        ).length;
        const maxCap = Math.max(1, a.maxConcurrentTasks ?? 1);
        const utilizationPct = Math.min(100, Math.round((executingCount / maxCap) * 100));
        const availabilityStatus: AutonomousAgentMonitorItem['availabilityStatus'] = !a.isOnline
          ? 'offline'
          : executingCount >= maxCap
            ? 'at_capacity'
            : executingCount > 0 || (a.liveState && a.liveState !== 'Idle' && a.liveState !== 'Completed')
              ? 'busy'
              : 'available';
        const recentMemories = memoryRows
          .filter((m) => m.agentId === a.id)
          .slice(0, 4)
          .map((m) => ({
            id: m.id,
            memoryType: m.memoryType,
            content: m.content,
            sourceRef: m.sourceRef,
            createdAt: m.createdAt.toISOString(),
          }));

        return {
          id: a.id,
          code: a.code,
          name: a.name,
          roleTitle: a.roleTitle,
          department: a.department,
          description: a.description,
          status: a.status,
          isOnline: a.isOnline,
          lastHeartbeatAt: a.lastHeartbeatAt.toISOString(),
          skills: safeJsonArray(a.skillsJson),
          tools: safeJsonArray(a.toolsJson),
          dataPermissions: safeJsonArray(a.dataPermissionsJson),
          actionPermissions: safeJsonArray(a.actionPermissionsJson),
          requiresOwnerApprovalFor: safeJsonArray(a.requiresOwnerApprovalForJson),
          currentActivity: a.currentActivity,
          liveState: (a.liveState || 'Idle') as LiveAgentState,
          systemInstructions: a.systemInstructions || a.description,
          memorySummary: a.memorySummary,
          activeTasksCount: activeCount,
          maxConcurrentTasks: maxCap,
          utilizationPct,
          availabilityStatus,
          tasksCompletedCount: a.tasksCompletedCount,
          tasksFailedCount: a.tasksFailedCount,
          avgLatencyMs: a.avgLatencyMs,
          totalTokensUsed: a.totalTokensUsed,
          recentMemories,
        };
      });

      const onlineSet = new Set(getOnlineMemberIds(orgId));
      const employees = memberRows.map((m) => {
        const role = roleMap.get(m.jobRoleId);
        const activeProj = m.activeProjectId ? projectMap.get(m.activeProjectId) : undefined;
        return {
          id: m.id,
          fullName: m.fullName,
          jobRoleName: role?.name ?? 'Karyawan',
          department: role?.department ?? 'Office Pusat',
          officeZone: m.officeZone,
          currentActivity: m.currentActivity,
          isOnline: onlineSet.has(m.id),
          activeProjectName: activeProj?.name ?? null,
        };
      });

      const pendingApprovals = scopedApprovalRows.map((ap) => {
        const linkedTask = formattedTasks.find((t) => t.approvalId === ap.id);
        return {
          id: ap.id,
          agentId: ap.agentId,
          agentName: agentMap.get(ap.agentId)?.name ?? `Agen #${ap.agentId}`,
          title: ap.title,
          actionType: ap.actionType,
          summary: ap.summary,
          requestedByName: ap.requestedByName,
          status: ap.status,
          linkedTaskId: linkedTask?.id ?? null,
          linkedTaskCode: linkedTask?.code ?? null,
          createdAt: ap.createdAt.toISOString(),
        };
      });

      const blockedTasks = formattedTasks.filter(
        (t) => t.status === 'BLOCKED' || t.status === 'FAILED',
      );

      // Aggregate AI Usage & Cost (scoped to Owner / audit:read)
      let totalPromptTokens = 0;
      let totalCompletionTokens = 0;
      let totalTokens = 0;
      let totalEstimatedCostUsd = 0;
      const byAgentAgg = new Map<
        string,
        { calls: number; totalTokens: number; estimatedCostUsd: number; latencySum: number }
      >();

      for (const u of scopedUsageRows) {
        totalPromptTokens += u.promptTokens;
        totalCompletionTokens += u.completionTokens;
        totalTokens += u.totalTokens;
        const cost = Number(u.estimatedCostUsd) || 0;
        totalEstimatedCostUsd += cost;

        const curr = byAgentAgg.get(u.agentName) ?? {
          calls: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          latencySum: 0,
        };
        curr.calls += 1;
        curr.totalTokens += u.totalTokens;
        curr.estimatedCostUsd += cost;
        curr.latencySum += u.latencyMs;
        byAgentAgg.set(u.agentName, curr);
      }

      const engineStats = getWorkforceEngineStats();
      const workforceSummary = {
        activeTasksCount: formattedTasks.filter((t) =>
          ['ACCEPTED', 'IN_PROGRESS', 'REVIEW'].includes(t.status),
        ).length,
        waitingTasksCount: formattedTasks.filter((t) =>
          ['PENDING', 'ASSIGNED', 'NEEDS_APPROVAL'].includes(t.status),
        ).length,
        failedTasksCount: formattedTasks.filter((t) => t.status === 'FAILED').length,
        blockedTasksCount: formattedTasks.filter((t) => t.status === 'BLOCKED').length,
        overdueTasksCount: formattedTasks.filter((t) => t.isOverdue).length,
        completedTasksCount: formattedTasks.filter((t) => t.status === 'COMPLETED').length,
        activeAgentsCount: agents.filter(
          (a) => a.availabilityStatus === 'busy' || a.availabilityStatus === 'at_capacity',
        ).length,
        totalDurationMs: formattedTasks.reduce((acc, t) => acc + (t.totalDurationMs ?? 0), 0),
      };

      const payload: AutonomousOverviewPayload = {
        controlState: {
          isPaused: control.isPaused,
          emergencyStopped: control.emergencyStopped,
          emergencyReason: control.emergencyReason,
          maxConcurrentTasks: control.maxConcurrentTasks,
          lastSupervisionAt: control.lastSupervisionAt
            ? control.lastSupervisionAt.toISOString()
            : null,
          updatedByName: control.updatedByName,
          workerActive: isSupervisionWorkerActive(),
          workerId: engineStats.workerId,
          inFlightCount: engineStats.inFlightCount,
          inFlightTaskIds: engineStats.inFlightTaskIds,
        },
        workforceSummary,
        commands,
        handoffs,
        agentRuns,
        agents,
        employees,
        pendingApprovals,
        blockedTasks,
        supervisionLogs: scopedSupervisionRows.map((s) => ({
          id: s.id,
          commandId: s.commandId,
          phase: s.phase as SupervisionPhase,
          summary: s.summary,
          actionTaken: s.actionTaken,
          createdAt: s.createdAt.toISOString(),
        })),
        recentMessages: scopedMsgRows.map((m) => ({
          id: m.id,
          channelId: m.channelId,
          channelName: channelMap.get(m.channelId)?.name ?? `Channel #${m.channelId}`,
          senderName: m.senderName,
          senderRoleLabel: m.senderRoleLabel,
          senderAgentId: m.senderAgentId,
          messageType: m.messageType,
          content: m.content,
          createdAt: m.createdAt.toISOString(),
        })),
        neuralActivity: scopedNeuralRows.map((n) => ({
          id: n.id,
          entityType: n.entityType,
          code: n.code,
          title: n.title,
          accessScope: n.accessScope,
          verificationStatus: n.verificationStatus,
          sourceRef: n.sourceRef,
          ownerName: n.ownerName,
          updatedAt: n.updatedAt.toISOString(),
        })),
        aiUsage: {
          totalCalls: scopedUsageRows.length,
          totalPromptTokens,
          totalCompletionTokens,
          totalTokens,
          totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(6)),
          byAgent: Array.from(byAgentAgg.entries()).map(([agentName, agg]) => ({
            agentName,
            calls: agg.calls,
            totalTokens: agg.totalTokens,
            estimatedCostUsd: Number(agg.estimatedCostUsd.toFixed(6)),
            avgLatencyMs: agg.calls > 0 ? Math.round(agg.latencySum / agg.calls) : 0,
          })),
          recentLogs: scopedUsageRows.slice(0, 20).map((u) => ({
            id: u.id,
            agentName: u.agentName,
            model: u.model,
            operation: u.operation,
            totalTokens: u.totalTokens,
            estimatedCostUsd: u.estimatedCostUsd,
            latencyMs: u.latencyMs,
            status: u.status,
            createdAt: u.createdAt.toISOString(),
          })),
        },
      };

      res.json(payload);
    } catch (err) {
      console.error('GET /api/autonomous/overview failed:', err);
      res.status(500).json({ error: 'Gagal memuat data Owner Command Center.' });
    }
  },
);

autonomousRouter.post('/commands', requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const body = req.body as {
      commandText?: string;
      priority?: 'Rendah' | 'Sedang' | 'Tinggi' | 'Kritis';
      idempotencyKey?: string;
      maxBudgetUsd?: number;
    };

    const parsedBudget =
      typeof body.maxBudgetUsd === 'number' &&
      Number.isFinite(body.maxBudgetUsd) &&
      body.maxBudgetUsd > 0 &&
      body.maxBudgetUsd <= 50
        ? body.maxBudgetUsd
        : undefined;

    const result = await submitOwnerCommand(actor, {
      commandText: String(body.commandText ?? ''),
      priority: body.priority,
      idempotencyKey: body.idempotencyKey,
      maxBudgetUsd: parsedBudget,
    });

    res.status(result.deduplicated ? 200 : 201).json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal menjalankan perintah otonom.';
    res.status(400).json({ error: msg });
  }
});

autonomousRouter.patch('/commands/:id/control', requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const commandId = Number(req.params['id']);
    if (!Number.isInteger(commandId) || commandId <= 0) {
      res.status(400).json({ error: 'ID perintah tidak valid.' });
      return;
    }

    const body = req.body as {
      action?: 'pause' | 'resume' | 'cancel' | 'priority';
      priority?: 'Rendah' | 'Sedang' | 'Tinggi' | 'Kritis';
      reason?: string;
    };

    const [cmd] = await db
      .select()
      .from(autonomousCommands)
      .where(
        and(
          eq(autonomousCommands.id, commandId),
          eq(autonomousCommands.organizationId, actor.organizationId),
        ),
      );
    if (!cmd) {
      res.status(404).json({ error: 'Perintah otonom tidak ditemukan.' });
      return;
    }

    if (body.action === 'pause') {
      await db
        .update(autonomousCommands)
        .set({ status: 'PAUSED', updatedAt: new Date() })
        .where(eq(autonomousCommands.id, cmd.id));
    } else if (body.action === 'resume') {
      await db
        .update(autonomousCommands)
        .set({ status: 'RUNNING', updatedAt: new Date() })
        .where(eq(autonomousCommands.id, cmd.id));
      triggerSupervisionSoon();
    } else if (body.action === 'cancel') {
      await db
        .update(autonomousCommands)
        .set({ status: 'CANCELLED', updatedAt: new Date() })
        .where(eq(autonomousCommands.id, cmd.id));

      const openTasks = await db
        .select()
        .from(autonomousTasks)
        .where(
          and(
            eq(autonomousTasks.commandId, cmd.id),
            inArray(autonomousTasks.status, ['PENDING', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'NEEDS_APPROVAL', 'BLOCKED']),
          ),
        );
      for (const t of openTasks) {
        await transitionTaskStatus({
          organizationId: actor.organizationId,
          taskId: t.id,
          toStatus: 'CANCELLED',
          reason: body.reason || 'Perintah dibatalkan langsung oleh Owner.',
          actorType: 'owner',
          actorName: actor.effectiveName,
          extraFields: {
            lockedBy: null,
            lockedAt: null,
            lockToken: null,
            leaseExpiresAt: null,
            nextRetryAt: null,
          },
        });
      }
    } else if (body.action === 'priority' && body.priority) {
      await db
        .update(autonomousCommands)
        .set({ priority: body.priority, updatedAt: new Date() })
        .where(eq(autonomousCommands.id, cmd.id));
      await db
        .update(autonomousTasks)
        .set({
          priority: body.priority,
          priorityScore: priorityToScore(body.priority),
          updatedAt: new Date(),
        })
        .where(eq(autonomousTasks.commandId, cmd.id));
    } else {
      res.status(400).json({ error: 'Aksi kontrol tidak dikenali.' });
      return;
    }

    await recordAudit({
      organizationId: actor.organizationId,
      category: 'autonomous_control',
      action: `command_${body.action}`,
      actorName: actor.effectiveName,
      actorRole: 'Owner',
      targetType: 'autonomous_command',
      targetLabel: cmd.code,
      detail: `Owner menjalankan kontrol ${body.action}${body.priority ? ` (${body.priority})` : ''}.`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'autonomous:command_updated',
      payload: { commandId: cmd.id, action: body.action },
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('PATCH /commands/:id/control error:', err);
    res.status(500).json({ error: 'Gagal mengubah status perintah otonom.' });
  }
});

autonomousRouter.post('/control/:mode', requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const mode = req.params['mode'];
    const reason = String((req.body as { reason?: string })?.reason ?? '').trim();

    await getOrCreateControlState(actor.organizationId);

    if (mode === 'pause') {
      await db
        .update(autonomousControlState)
        .set({ isPaused: true, updatedByName: actor.effectiveName, updatedAt: new Date() })
        .where(eq(autonomousControlState.organizationId, actor.organizationId));
    } else if (mode === 'emergency-stop') {
      await executeEmergencyStop(actor.organizationId, actor.effectiveName, reason);
    } else if (mode === 'resume') {
      await executeResumeControl(actor.organizationId, actor.effectiveName);
    } else {
      res.status(400).json({ error: 'Mode kontrol tidak valid.' });
      return;
    }

    await recordAudit({
      organizationId: actor.organizationId,
      category: 'autonomous_safety',
      action: `org_control_${mode}`,
      actorName: actor.effectiveName,
      actorRole: 'Owner',
      targetType: 'organization',
      targetLabel: `Org #${actor.organizationId}`,
      detail: reason || `Owner mengubah status kontrol otonom ke ${mode}.`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'autonomous:control_updated',
      payload: { mode, updatedBy: actor.effectiveName },
    });

    res.json({ ok: true, mode });
  } catch (err) {
    console.error('POST /control/:mode error:', err);
    res.status(500).json({ error: 'Gagal memperbarui kontrol keamanan otonom.' });
  }
});

autonomousRouter.patch('/control/config', requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const body = req.body as {
      maxConcurrentTasks?: number;
      agentCapacity?: {
        agentId: number;
        maxConcurrentTasks?: number;
        isOnline?: boolean;
      };
    };

    const current = await getOrCreateControlState(actor.organizationId);
    let nextMaxConcurrent = current.maxConcurrentTasks;

    if (body.maxConcurrentTasks !== undefined) {
      const parsed = Number(body.maxConcurrentTasks);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 6) {
        res.status(400).json({ error: 'Batas concurrency organisasi harus bilangan bulat antara 1 dan 6.' });
        return;
      }
      nextMaxConcurrent = parsed;
      await db
        .update(autonomousControlState)
        .set({
          maxConcurrentTasks: parsed,
          updatedByName: actor.effectiveName,
          updatedAt: new Date(),
        })
        .where(eq(autonomousControlState.organizationId, actor.organizationId));
    }

    if (body.agentCapacity) {
      const { agentId, maxConcurrentTasks: agentCap, isOnline } = body.agentCapacity;
      if (!Number.isInteger(agentId) || agentId <= 0) {
        res.status(400).json({ error: 'ID agen tidak valid.' });
        return;
      }
      const [existingAgent] = await db
        .select()
        .from(agentProfiles)
        .where(
          and(
            eq(agentProfiles.id, agentId),
            eq(agentProfiles.organizationId, actor.organizationId),
          ),
        );
      if (!existingAgent) {
        res.status(404).json({ error: 'Profil agen tidak ditemukan.' });
        return;
      }
      const patch: Partial<typeof agentProfiles.$inferInsert> = {};
      if (agentCap !== undefined) {
        const parsedCap = Number(agentCap);
        if (!Number.isInteger(parsedCap) || parsedCap < 1 || parsedCap > 4) {
          res.status(400).json({ error: 'Kapasitas paralel agen harus antara 1 dan 4.' });
          return;
        }
        patch.maxConcurrentTasks = parsedCap;
      }
      if (typeof isOnline === 'boolean') {
        patch.isOnline = isOnline;
      }
      if (Object.keys(patch).length > 0) {
        await db.update(agentProfiles).set(patch).where(eq(agentProfiles.id, agentId));
        broadcastToOrganization(actor.organizationId, {
          type: 'agent:updated',
          payload: { agentId, ...patch },
        });
      }
    }

    await recordAudit({
      organizationId: actor.organizationId,
      category: 'autonomous_control',
      action: 'workforce_config_updated',
      actorName: actor.effectiveName,
      actorRole: 'Owner',
      targetType: 'organization',
      targetLabel: `Org #${actor.organizationId}`,
      detail: `Owner memperbarui konfigurasi Workforce Engine (maxConcurrentTasks=${nextMaxConcurrent}${
        body.agentCapacity ? `, agentId=${body.agentCapacity.agentId}` : ''
      }).`,
    });

    broadcastToOrganization(actor.organizationId, {
      type: 'autonomous:control_updated',
      payload: { maxConcurrentTasks: nextMaxConcurrent, updatedBy: actor.effectiveName },
    });

    triggerSupervisionSoon();
    res.json({ ok: true, maxConcurrentTasks: nextMaxConcurrent });
  } catch (err) {
    console.error('PATCH /control/config error:', err);
    res.status(500).json({ error: 'Gagal memperbarui konfigurasi Workforce Engine.' });
  }
});

autonomousRouter.post('/tasks/:id/action', requireOwner, async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const taskId = Number(req.params['id']);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      res.status(400).json({ error: 'ID tugas tidak valid.' });
      return;
    }

    const body = req.body as {
      action?: 'retry' | 'reassign' | 'cancel' | 'revise';
      agentId?: number;
      note?: string;
    };

    const [task] = await db
      .select()
      .from(autonomousTasks)
      .where(
        and(
          eq(autonomousTasks.id, taskId),
          eq(autonomousTasks.organizationId, actor.organizationId),
        ),
      );
    if (!task) {
      res.status(404).json({ error: 'Tugas otonom tidak ditemukan.' });
      return;
    }

    if (body.action === 'retry') {
      await transitionTaskStatus({
        organizationId: actor.organizationId,
        taskId: task.id,
        toStatus: 'ASSIGNED',
        reason: body.note || 'Owner memulai ulang tugas dari Command Center.',
        actorType: 'owner',
        actorName: actor.effectiveName,
        extraFields: {
          retryCount: 0,
          lastError: null,
          deadLetterReason: null,
          lockedBy: null,
          lockedAt: null,
          lockToken: null,
          leaseExpiresAt: null,
          nextRetryAt: null,
        },
      });
      await db
        .update(autonomousCommands)
        .set({ status: 'RUNNING', updatedAt: new Date() })
        .where(eq(autonomousCommands.id, task.commandId));
      triggerSupervisionSoon();
    } else if (body.action === 'revise') {
      const feedback = String(body.note ?? '').trim() || 'Owner meminta penyempurnaan dan revisi hasil kerja ini.';
      await transitionTaskStatus({
        organizationId: actor.organizationId,
        taskId: task.id,
        toStatus: 'ASSIGNED',
        reason: `Permintaan Revisi Owner (${actor.effectiveName}): ${feedback}`,
        actorType: 'owner',
        actorName: actor.effectiveName,
        extraFields: {
          verificationNotes: `INSTRUKSI REVISI OWNER: ${feedback}`,
          verifiedByCoordinator: false,
          retryCount: 0,
          deadLetterReason: null,
          lockedBy: null,
          lockedAt: null,
          lockToken: null,
          leaseExpiresAt: null,
          nextRetryAt: null,
        },
      });
      await db
        .update(autonomousCommands)
        .set({ status: 'RUNNING', completedAt: null, updatedAt: new Date() })
        .where(eq(autonomousCommands.id, task.commandId));

      if (task.channelId) {
        await postAgentChatMessage({
          organizationId: actor.organizationId,
          channelId: task.channelId,
          projectId: task.projectId,
          autonomousTaskId: task.id,
          senderName: actor.effectiveName,
          senderRoleLabel: 'Owner',
          messageType: 'notification',
          content: `📝 **Permintaan Revisi dari Owner** untuk [${task.code}] *${task.title}*:\n${feedback}`,
        });
      }

      broadcastToOrganization(actor.organizationId, {
        type: 'autonomous:command_updated',
        payload: { commandId: task.commandId, status: 'RUNNING' },
      });
      triggerSupervisionSoon();
    } else if (body.action === 'reassign' && body.agentId) {
      const [ag] = await db
        .select()
        .from(agentProfiles)
        .where(
          and(
            eq(agentProfiles.id, body.agentId),
            eq(agentProfiles.organizationId, actor.organizationId),
          ),
        );
      if (!ag) {
        res.status(404).json({ error: 'Agen tujuan tidak ditemukan.' });
        return;
      }
      await transitionTaskStatus({
        organizationId: actor.organizationId,
        taskId: task.id,
        toStatus: 'ASSIGNED',
        reason: `Owner menugaskan ulang ke ${ag.name}: ${body.note || 'Pemulihan tugas terblokir.'}`,
        actorType: 'owner',
        actorName: actor.effectiveName,
        extraFields: {
          assignedAgentId: ag.id,
          retryCount: 0,
          lastError: null,
          deadLetterReason: null,
          lockedBy: null,
          lockedAt: null,
          lockToken: null,
          leaseExpiresAt: null,
          nextRetryAt: null,
        },
      });
      await db
        .update(autonomousCommands)
        .set({ status: 'RUNNING', updatedAt: new Date() })
        .where(eq(autonomousCommands.id, task.commandId));
      triggerSupervisionSoon();
    } else if (body.action === 'cancel') {
      await transitionTaskStatus({
        organizationId: actor.organizationId,
        taskId: task.id,
        toStatus: 'CANCELLED',
        reason: body.note || 'Dibatalkan oleh Owner.',
        actorType: 'owner',
        actorName: actor.effectiveName,
        extraFields: {
          lockedBy: null,
          lockedAt: null,
          lockToken: null,
          leaseExpiresAt: null,
          nextRetryAt: null,
        },
      });
      await reconcileCommandStatus(
        actor.organizationId,
        task.commandId,
        actor.effectiveName,
        task.code,
      );
    } else {
      res.status(400).json({ error: 'Aksi tugas tidak valid.' });
      return;
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('POST /tasks/:id/action error:', err);
    res.status(500).json({ error: 'Gagal memproses aksi tugas.' });
  }
});

autonomousRouter.post(
  '/approvals/:id/decide',
  requirePermission('agents:approve'),
  async (req: AuthRequest, res) => {
    try {
      const actor = req.actor!;
      const approvalId = Number(req.params['id']);
      const body = req.body as { decision?: 'Disetujui' | 'Ditolak'; decisionNote?: string };

      if (!Number.isInteger(approvalId) || approvalId <= 0) {
        res.status(400).json({ error: 'ID persetujuan tidak valid.' });
        return;
      }
      if (body.decision !== 'Disetujui' && body.decision !== 'Ditolak') {
        res.status(400).json({ error: 'Keputusan harus Disetujui atau Ditolak.' });
        return;
      }

      const [existing] = await db
        .select()
        .from(agentApprovals)
        .where(
          and(
            eq(agentApprovals.id, approvalId),
            eq(agentApprovals.organizationId, actor.organizationId),
          ),
        );
      if (!existing) {
        res.status(404).json({ error: 'Permintaan persetujuan tidak ditemukan.' });
        return;
      }

      const [updated] = await db
        .update(agentApprovals)
        .set({
          status: body.decision,
          decisionNote: body.decisionNote ?? null,
          reviewedByName: actor.effectiveName,
          reviewedAt: new Date(),
        })
        .where(eq(agentApprovals.id, existing.id))
        .returning();

      await handleApprovalDecisionSideEffect({
        organizationId: actor.organizationId,
        approvalId: existing.id,
        approved: body.decision === 'Disetujui',
        reviewerName: actor.effectiveName,
        decisionNote: body.decisionNote,
      });

      await recordActivity({
        organizationId: actor.organizationId,
        eventType: 'approval_decided',
        title: `Persetujuan ${body.decision}: ${existing.title}`,
        summary: body.decisionNote || `Ditinjau oleh ${actor.effectiveName}`,
        actorName: actor.effectiveName,
        sourceType: 'agent_approval',
        sourceId: existing.id,
        sourceLabel: `APR-${existing.id}`,
      });

      broadcastToOrganization(actor.organizationId, {
        type: 'agent:updated',
        payload: { approvalId: existing.id, status: body.decision },
      });

      res.json({ approval: updated });
    } catch (err) {
      console.error('POST /approvals/:id/decide error:', err);
      res.status(500).json({ error: 'Gagal menyimpan keputusan persetujuan.' });
    }
  },
);

autonomousRouter.post('/supervise-now', requireOwner, async (_req: AuthRequest, res) => {
  void runSupervisionCycle();
  res.json({ ok: true, triggered: true });
});

autonomousRouter.post(
  '/knowledge/semantic-search',
  requirePermission('neural:read'),
  async (req: AuthRequest, res) => {
    try {
      const actor = req.actor!;
      const query = String((req.body as { query?: string })?.query ?? '').trim();
      if (!query) {
        res.json({ results: [] });
        return;
      }
      const results = await semanticSearchKnowledge(actor, query, 8);
      res.json({ results });
    } catch (err) {
      console.error('POST /knowledge/semantic-search error:', err);
      res.status(500).json({ error: 'Gagal menjalankan pencarian semantik Neural Network.' });
    }
  },
);
