import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  activityEvents,
  agentProfiles,
  aiUsageLogs,
  auditEvents,
  autonomousCommands,
} from '../../db/schema.ts';
import { broadcastToOrganization } from '../realtime.ts';

// Estimated per-1M token rates (USD) for transparent cost monitoring
const MODEL_COST_PER_1M: Record<string, { input: number; output: number }> = {
  'gemini-4-hydrogen': { input: 0.15, output: 0.6 },
  'gemini-4-neon': { input: 0.3, output: 1.2 },
  'gemini-embedding-2': { input: 0.02, output: 0.0 },
};

export function estimateCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const rate = MODEL_COST_PER_1M[model] ?? { input: 0.15, output: 0.6 };
  const safePrompt = Math.max(0, promptTokens);
  const safeCompletion = Math.max(0, completionTokens);
  const cost = (safePrompt / 1_000_000) * rate.input + (safeCompletion / 1_000_000) * rate.output;
  return Number(cost.toFixed(6));
}

export async function incrementAgentCompletedCount(agentId: number): Promise<void> {
  await db
    .update(agentProfiles)
    .set({
      tasksCompletedCount: sql`${agentProfiles.tasksCompletedCount} + 1`,
      lastHeartbeatAt: new Date(),
    })
    .where(eq(agentProfiles.id, agentId));
}

export async function incrementAgentFailedCount(agentId: number): Promise<void> {
  await db
    .update(agentProfiles)
    .set({
      tasksFailedCount: sql`${agentProfiles.tasksFailedCount} + 1`,
      lastHeartbeatAt: new Date(),
    })
    .where(eq(agentProfiles.id, agentId));
}

/**
 * Atomically checks step + USD budget ceiling and increments current_steps by 1.
 * Prevents concurrent workers from exceeding maxSteps or maxBudgetUsd under parallel execution.
 */
export async function reserveCommandStepAtomic(commandId: number): Promise<{
  allowed: boolean;
  reason?: string;
}> {
  const [updated] = await db
    .update(autonomousCommands)
    .set({
      currentSteps: sql`${autonomousCommands.currentSteps} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(autonomousCommands.id, commandId),
        sql`${autonomousCommands.currentSteps} < ${autonomousCommands.maxSteps}`,
        sql`COALESCE(NULLIF(${autonomousCommands.spentCostUsd}, ''), '0')::numeric < COALESCE(NULLIF(${autonomousCommands.maxBudgetUsd}, ''), '0.500000')::numeric`,
      ),
    )
    .returning({
      id: autonomousCommands.id,
      currentSteps: autonomousCommands.currentSteps,
    });

  if (updated) {
    return { allowed: true };
  }

  const [cmd] = await db
    .select({
      currentSteps: autonomousCommands.currentSteps,
      maxSteps: autonomousCommands.maxSteps,
      spentCostUsd: autonomousCommands.spentCostUsd,
      maxBudgetUsd: autonomousCommands.maxBudgetUsd,
    })
    .from(autonomousCommands)
    .where(eq(autonomousCommands.id, commandId));

  if (!cmd) {
    return { allowed: false, reason: 'Perintah otonom tidak ditemukan.' };
  }
  const spent = Number(cmd.spentCostUsd) || 0;
  const maxBudget = Number(cmd.maxBudgetUsd) || 0.5;
  if (spent >= maxBudget) {
    return {
      allowed: false,
      reason: `Batas anggaran AI proyek ($${maxBudget.toFixed(4)}) tercapai ($${spent.toFixed(4)}). Menunggu keputusan Owner.`,
    };
  }
  return {
    allowed: false,
    reason: `Batas maksimum langkah eksekusi proyek (${cmd.maxSteps}) tercapai untuk mencegah runaway loop.`,
  };
}

export async function recordAudit(params: {
  organizationId: number;
  category: string;
  action: string;
  actorName: string;
  actorRole: string;
  targetType: string;
  targetLabel: string;
  detail: string;
}) {
  const [row] = await db.insert(auditEvents).values(params).returning();
  return row;
}

export async function recordActivity(params: {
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
  const [row] = await db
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
    payload: { activityId: row.id, title: row.title, eventType: row.eventType },
  });
  return row;
}

export async function recordAiUsage(params: {
  organizationId: number;
  commandId?: number | null;
  taskId?: number | null;
  agentId?: number | null;
  agentName: string;
  model: string;
  operation: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  status: 'success' | 'error';
}) {
  const safePrompt = Math.max(0, Math.round(params.promptTokens));
  const safeCompletion = Math.max(0, Math.round(params.completionTokens));
  const totalTokens = safePrompt + safeCompletion;
  const safeLatency = Math.max(0, Math.round(params.latencyMs));
  const costUsd = estimateCostUsd(params.model, safePrompt, safeCompletion);

  const [row] = await db
    .insert(aiUsageLogs)
    .values({
      organizationId: params.organizationId,
      commandId: params.commandId ?? null,
      taskId: params.taskId ?? null,
      agentId: params.agentId ?? null,
      agentName: params.agentName,
      model: params.model,
      operation: params.operation,
      promptTokens: safePrompt,
      completionTokens: safeCompletion,
      totalTokens,
      estimatedCostUsd: costUsd.toFixed(6),
      latencyMs: safeLatency,
      status: params.status,
    })
    .returning();

  // Atomic SQL increment on autonomous_commands.spent_cost_usd (zero lost updates under concurrency)
  if (params.commandId && costUsd > 0) {
    await db
      .update(autonomousCommands)
      .set({
        spentCostUsd: sql`to_char(COALESCE(NULLIF(${autonomousCommands.spentCostUsd}, ''), '0')::numeric + ${costUsd.toFixed(6)}::numeric, 'FM999999990.000000')`,
        updatedAt: new Date(),
      })
      .where(eq(autonomousCommands.id, params.commandId));
  }

  // Atomic SQL increment on agent_profiles.total_tokens_used and exponential moving average latency
  if (params.agentId) {
    await db
      .update(agentProfiles)
      .set({
        totalTokensUsed: sql`${agentProfiles.totalTokensUsed} + ${totalTokens}`,
        avgLatencyMs: sql`CASE WHEN ${agentProfiles.avgLatencyMs} = 0 THEN ${safeLatency} ELSE ROUND((${agentProfiles.avgLatencyMs} * 3 + ${safeLatency})::numeric / 4)::integer END`,
        lastHeartbeatAt: new Date(),
      })
      .where(eq(agentProfiles.id, params.agentId));
  }

  broadcastToOrganization(params.organizationId, {
    type: 'autonomous:usage_updated',
    payload: {
      usageId: row.id,
      commandId: params.commandId ?? null,
      taskId: params.taskId ?? null,
      agentId: params.agentId ?? null,
      agentName: params.agentName,
      totalTokens,
      estimatedCostUsd: costUsd,
      latencyMs: safeLatency,
    },
  });

  return row;
}
