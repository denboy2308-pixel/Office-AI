import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agentProfiles,
  autonomousTasks,
  channels,
  messages,
  taskHandoffs,
} from '../../db/schema.ts';
import { broadcastToChannel, broadcastToOrganization } from '../realtime.ts';
import { recordActivity, recordAudit } from './auditService.ts';
import { indexMemoryEmbedding } from './knowledgeService.ts';
import { parseNumberArray, priorityToScore, transitionTaskStatus } from './taskQueue.ts';

const MAX_DELEGATION_DEPTH = 3;

export async function postAgentChatMessage(params: {
  organizationId: number;
  channelId: number;
  projectId?: number | null;
  autonomousTaskId?: number | null;
  senderAgentId?: number | null;
  senderName: string;
  senderRoleLabel: string;
  content: string;
  messageType?: 'chat' | 'handoff' | 'system' | 'artifact' | 'notification';
  citations?: Array<{ sourceType: string; title: string; code?: string }>;
}) {
  const [channelRow] = await db
    .select({ id: channels.id, isPrivate: channels.isPrivate })
    .from(channels)
    .where(and(eq(channels.id, params.channelId), eq(channels.organizationId, params.organizationId)));

  const isPrivateChannel = Boolean(channelRow?.isPrivate);

  const [msg] = await db
    .insert(messages)
    .values({
      organizationId: params.organizationId,
      channelId: params.channelId,
      senderAgentId: params.senderAgentId ?? null,
      senderName: params.senderName,
      senderRoleLabel: params.senderRoleLabel,
      content: params.content,
      projectId: params.projectId ?? null,
      autonomousTaskId: params.autonomousTaskId ?? null,
      messageType: params.messageType ?? 'chat',
      isPrivate: isPrivateChannel,
      isSensitive: false,
      citationsJson: JSON.stringify(params.citations ?? []),
    })
    .returning();

  await broadcastToChannel(params.organizationId, params.channelId, {
    type: 'message:created',
    payload: {
      channelId: params.channelId,
      messageId: msg.id,
      senderName: params.senderName,
      senderAgentId: params.senderAgentId ?? null,
      messageType: msg.messageType,
      contentPreview: params.content.slice(0, 140),
      message: {
        id: msg.id,
        channelId: msg.channelId,
        senderMemberId: msg.senderMemberId,
        senderAgentId: msg.senderAgentId,
        senderName: msg.senderName,
        senderRoleLabel: msg.senderRoleLabel,
        content: msg.content,
        replyToMessageId: msg.replyToMessageId,
        messageType: msg.messageType,
        isPrivate: msg.isPrivate,
        isSensitive: msg.isSensitive,
        citations: params.citations ?? [],
        promotedIssueId: msg.promotedIssueId,
        promotedKnowledgeId: msg.promotedKnowledgeId,
        createdAt: msg.createdAt.toISOString(),
      },
    },
  });

  // Automatically index non-private, non-sensitive agent communication into Neural Network memory
  if (!isPrivateChannel && params.content.length >= 25) {
    void indexMemoryEmbedding({
      organizationId: params.organizationId,
      entityType: 'agent_communication',
      entityId: msg.id,
      code: `MSG-${msg.id}`,
      title: `Komunikasi ${params.senderName} (${params.messageType ?? 'chat'})`,
      contentText: params.content,
      accessScope: params.projectId ? `project:${params.projectId}` : 'office_pusat',
      verificationStatus: 'draft',
      sourceRef: `Channel #${params.channelId} / Msg #${msg.id}`,
      ownerName: params.senderName,
      isSensitive: false,
    });
  }

  return msg;
}

export function broadcastAgentTyping(
  organizationId: number,
  channelId: number,
  agentName: string,
  isTyping: boolean,
) {
  void broadcastToChannel(organizationId, channelId, {
    type: 'typing:updated',
    payload: {
      channelId,
      memberId: -1,
      memberName: agentName,
      isTyping,
    },
  });
}

export async function createStructuredHandoff(params: {
  organizationId: number;
  commandId: number;
  projectId: number | null;
  channelId: number | null;
  sourceTaskId: number;
  fromAgentId: number;
  toAgentId: number;
  objective: string;
  instructions: string;
  contextSummary: string;
  sourceRefs: string[];
  expectedOutput: string;
  deadlineAt?: Date | null;
  currentDepth: number;
  existingChain: number[];
}) {
  // Guard 1: Prevent self-delegation & circular delegation
  if (params.fromAgentId === params.toAgentId || params.existingChain.includes(params.toAgentId)) {
    const [fromAg] = await db
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.id, params.fromAgentId));
    const [toAg] = await db
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.id, params.toAgentId));

    const [rejected] = await db
      .insert(taskHandoffs)
      .values({
        organizationId: params.organizationId,
        commandId: params.commandId,
        projectId: params.projectId,
        sourceTaskId: params.sourceTaskId,
        fromAgentId: params.fromAgentId,
        toAgentId: params.toAgentId,
        objective: params.objective,
        instructions: params.instructions,
        contextSummary: params.contextSummary,
        sourceRefsJson: JSON.stringify(params.sourceRefs),
        expectedOutput: params.expectedOutput,
        deadlineAt: params.deadlineAt ?? null,
        status: 'REJECTED',
        rejectionReason: 'Ditolak otomatis: terdeteksi circular delegation / loop antaragen.',
        chainJson: JSON.stringify([...params.existingChain, params.fromAgentId]),
      })
      .returning();

    await recordAudit({
      organizationId: params.organizationId,
      category: 'handoff_guard',
      action: 'circular_delegation_blocked',
      actorName: fromAg?.name ?? 'Agen AI',
      actorRole: 'agent',
      targetType: 'task_handoff',
      targetLabel: `${fromAg?.name ?? params.fromAgentId} -> ${toAg?.name ?? params.toAgentId}`,
      detail: `Circular delegation dicegah untuk mencegah infinite loop pada command #${params.commandId}.`,
    });

    return { handoff: rejected, createdTask: null, blockedReason: rejected.rejectionReason };
  }

  // Guard 2: Max delegation depth cap
  if (params.currentDepth >= MAX_DELEGATION_DEPTH) {
    const [rejected] = await db
      .insert(taskHandoffs)
      .values({
        organizationId: params.organizationId,
        commandId: params.commandId,
        projectId: params.projectId,
        sourceTaskId: params.sourceTaskId,
        fromAgentId: params.fromAgentId,
        toAgentId: params.toAgentId,
        objective: params.objective,
        instructions: params.instructions,
        contextSummary: params.contextSummary,
        sourceRefsJson: JSON.stringify(params.sourceRefs),
        expectedOutput: params.expectedOutput,
        deadlineAt: params.deadlineAt ?? null,
        status: 'REJECTED',
        rejectionReason: `Ditolak otomatis: batas kedalaman delegasi (${MAX_DELEGATION_DEPTH}) tercapai.`,
        chainJson: JSON.stringify([...params.existingChain, params.fromAgentId]),
      })
      .returning();
    return { handoff: rejected, createdTask: null, blockedReason: rejected.rejectionReason };
  }

  // Guard 3: Prevent duplicate handoff for same sourceTaskId -> toAgentId
  const existingDup = await db
    .select()
    .from(taskHandoffs)
    .where(
      and(
        eq(taskHandoffs.sourceTaskId, params.sourceTaskId),
        eq(taskHandoffs.toAgentId, params.toAgentId),
      ),
    );
  if (existingDup.length > 0) {
    return {
      handoff: existingDup[0],
      createdTask: null,
      blockedReason: 'Delegasi serupa sudah tercatat (idempotency guard).',
    };
  }

  const [fromAgent] = await db
    .select()
    .from(agentProfiles)
    .where(eq(agentProfiles.id, params.fromAgentId));
  const [toAgent] = await db
    .select()
    .from(agentProfiles)
    .where(eq(agentProfiles.id, params.toAgentId));

  if (!fromAgent || !toAgent) {
    return { handoff: null, createdTask: null, blockedReason: 'Agen pengirim atau penerima tidak ditemukan.' };
  }

  const existingCommandTasks = await db
    .select({ id: autonomousTasks.id })
    .from(autonomousTasks)
    .where(eq(autonomousTasks.commandId, params.commandId));

  const code = `TSK-${params.commandId}-${String(existingCommandTasks.length + 1).padStart(2, '0')}`;
  const idempotencyKey = `handoff-${params.commandId}-${params.sourceTaskId}-${params.toAgentId}`;

  const [childTask] = await db
    .insert(autonomousTasks)
    .values({
      organizationId: params.organizationId,
      commandId: params.commandId,
      projectId: params.projectId,
      channelId: params.channelId,
      code,
      idempotencyKey,
      title: `Delegasi: ${params.objective.slice(0, 90)}`,
      description: params.contextSummary,
      instructions: params.instructions,
      acceptanceCriteria: `Menghasilkan: ${params.expectedOutput}. Terverifikasi oleh Chief Coordinator.`,
      expectedOutput: params.expectedOutput,
      assignedAgentId: toAgent.id,
      dependsOnTaskIdsJson: JSON.stringify([]),
      status: 'ASSIGNED',
      priority: 'Tinggi',
      priorityScore: priorityToScore('Tinggi'),
      delegationDepth: params.currentDepth + 1,
      maxRetries: 2,
      deadlineAt: params.deadlineAt ?? new Date(Date.now() + 2 * 60 * 60 * 1000),
    })
    .returning();

  await transitionTaskStatus({
    organizationId: params.organizationId,
    taskId: childTask.id,
    toStatus: 'ASSIGNED',
    reason: `Delegasi terstruktur diterima dari ${fromAgent.name} (${fromAgent.roleTitle}) ke ${toAgent.name}.`,
    actorType: 'agent',
    actorName: fromAgent.name,
  });

  const nextChain = [...params.existingChain, params.fromAgentId, params.toAgentId];
  const [handoff] = await db
    .insert(taskHandoffs)
    .values({
      organizationId: params.organizationId,
      commandId: params.commandId,
      projectId: params.projectId,
      sourceTaskId: params.sourceTaskId,
      targetTaskId: childTask.id,
      fromAgentId: params.fromAgentId,
      toAgentId: params.toAgentId,
      objective: params.objective,
      instructions: params.instructions,
      contextSummary: params.contextSummary,
      sourceRefsJson: JSON.stringify(params.sourceRefs),
      expectedOutput: params.expectedOutput,
      deadlineAt: params.deadlineAt ?? childTask.deadlineAt,
      status: 'ACCEPTED',
      responseNote: `${toAgent.name} menerima delegasi dan memasukkan ${code} ke antrean eksekusi.`,
      chainJson: JSON.stringify(nextChain),
    })
    .returning();

  if (params.channelId) {
    await postAgentChatMessage({
      organizationId: params.organizationId,
      channelId: params.channelId,
      projectId: params.projectId,
      autonomousTaskId: childTask.id,
      senderAgentId: fromAgent.id,
      senderName: fromAgent.name,
      senderRoleLabel: `Agen ${fromAgent.department}`,
      messageType: 'handoff',
      content: `🤝 **Handoff ke @${toAgent.name}** [${code}]\n• **Tujuan**: ${params.objective}\n• **Instruksi**: ${params.instructions}\n• **Output Diharapkan**: ${params.expectedOutput}\n• **Referensi**: ${params.sourceRefs.join(', ') || 'Konteks proyek aktif'}`,
    });
  }

  await recordActivity({
    organizationId: params.organizationId,
    projectId: params.projectId,
    eventType: 'agent_handoff',
    title: `Delegasi ${fromAgent.name} → ${toAgent.name}`,
    summary: `${code}: ${params.objective}`,
    actorName: fromAgent.name,
    sourceType: 'task_handoff',
    sourceId: handoff.id,
    sourceLabel: code,
  });

  broadcastToOrganization(params.organizationId, {
    type: 'autonomous:handoff_updated',
    payload: {
      handoffId: handoff.id,
      commandId: params.commandId,
      fromAgentId: fromAgent.id,
      toAgentId: toAgent.id,
      targetTaskId: childTask.id,
      status: handoff.status,
    },
  });

  return { handoff, createdTask: childTask, blockedReason: null };
}

export async function markHandoffCompletedForTask(
  organizationId: number,
  targetTaskId: number,
  responseNote: string,
) {
  const rows = await db
    .select()
    .from(taskHandoffs)
    .where(
      and(
        eq(taskHandoffs.organizationId, organizationId),
        eq(taskHandoffs.targetTaskId, targetTaskId),
      ),
    );
  for (const row of rows) {
    await db
      .update(taskHandoffs)
      .set({
        status: 'COMPLETED',
        responseNote,
        updatedAt: new Date(),
      })
      .where(eq(taskHandoffs.id, row.id));

    broadcastToOrganization(organizationId, {
      type: 'autonomous:handoff_updated',
      payload: {
        handoffId: row.id,
        commandId: row.commandId,
        targetTaskId,
        status: 'COMPLETED',
      },
    });
  }
}

export function extractChainFromHandoffs(
  sourceTaskId: number,
  allHandoffs: Array<{ targetTaskId: number | null; chainJson: string }>,
): number[] {
  const incoming = allHandoffs.find((h) => h.targetTaskId === sourceTaskId);
  if (!incoming) return [];
  return parseNumberArray(incoming.chainJson);
}
