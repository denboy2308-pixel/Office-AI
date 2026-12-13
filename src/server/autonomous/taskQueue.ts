import crypto from 'crypto';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agentProfiles,
  autonomousAgentRuns,
  autonomousCommands,
  autonomousControlState,
  autonomousTasks,
  autonomousTaskTransitions,
} from '../../db/schema.ts';
import { broadcastToOrganization } from '../realtime.ts';
import type { AutonomousCommandStatus, AutonomousTaskStatus } from '../../shared/types.ts';
import { recordAudit } from './auditService.ts';
import { syncAutonomousTaskToKanban } from './kanbanSync.ts';

export const STALE_LOCK_MS = 95_000;
export const DEFAULT_LEASE_MS = 60_000;
export const DEFAULT_BACKOFF_BASE_MS = 5_000;
export const MAX_BACKOFF_MS = 60_000;

export function priorityToScore(priority: string | null | undefined): number {
  switch (priority) {
    case 'Kritis':
      return 4;
    case 'Tinggi':
      return 3;
    case 'Rendah':
      return 1;
    case 'Sedang':
    default:
      return 2;
  }
}

export function computeExponentialBackoffMs(
  retryNumber: number,
  baseMs = DEFAULT_BACKOFF_BASE_MS,
): number {
  const attempt = Math.max(1, retryNumber);
  return Math.min(MAX_BACKOFF_MS, baseMs * Math.pow(2, attempt - 1));
}

export function parseNumberArray(raw: string | null | undefined): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)
      : [];
  } catch {
    return [];
  }
}

export async function getOrCreateControlState(organizationId: number) {
  const [existing] = await db
    .select()
    .from(autonomousControlState)
    .where(eq(autonomousControlState.organizationId, organizationId));
  if (existing) return existing;

  const [created] = await db
    .insert(autonomousControlState)
    .values({
      organizationId,
      isPaused: false,
      emergencyStopped: false,
      maxConcurrentTasks: 3,
      updatedByName: 'System',
    })
    .returning();
  return created;
}

export async function transitionTaskStatus(params: {
  organizationId: number;
  taskId: number;
  toStatus: AutonomousTaskStatus;
  reason: string;
  actorType: 'owner' | 'coordinator' | 'agent' | 'system';
  actorName: string;
  extraFields?: Partial<typeof autonomousTasks.$inferInsert>;
  expectedLockToken?: string;
}) {
  const [task] = await db
    .select()
    .from(autonomousTasks)
    .where(
      and(
        eq(autonomousTasks.id, params.taskId),
        eq(autonomousTasks.organizationId, params.organizationId),
      ),
    );
  if (!task) return null;

  const fromStatus = task.status;
  const whereConditions = [eq(autonomousTasks.id, task.id)];
  if (params.expectedLockToken) {
    whereConditions.push(eq(autonomousTasks.lockToken, params.expectedLockToken));
  }

  const extra = params.extraFields ?? {};
  const priorityScorePatch =
    extra.priority !== undefined && extra.priorityScore === undefined
      ? { priorityScore: priorityToScore(extra.priority) }
      : {};

  const terminalTimestampPatch =
    ['COMPLETED', 'CANCELLED'].includes(params.toStatus) && extra.completedAt === undefined
      ? { completedAt: new Date() }
      : {};

  const [updated] = await db
    .update(autonomousTasks)
    .set({
      status: params.toStatus,
      updatedAt: new Date(),
      ...priorityScorePatch,
      ...terminalTimestampPatch,
      ...extra,
    })
    .where(and(...whereConditions))
    .returning();

  // Fencing guard: if lockToken no longer matched, refuse stale state overwrite
  if (!updated) {
    return null;
  }

  await db.insert(autonomousTaskTransitions).values({
    organizationId: params.organizationId,
    taskId: task.id,
    fromStatus,
    toStatus: params.toStatus,
    reason: params.reason,
    actorType: params.actorType,
    actorName: params.actorName,
  });

  await recordAudit({
    organizationId: params.organizationId,
    category: 'autonomous_task',
    action: `task_${params.toStatus.toLowerCase()}`,
    actorName: params.actorName,
    actorRole: params.actorType,
    targetType: 'autonomous_task',
    targetLabel: `${task.code} — ${task.title}`,
    detail: `${fromStatus} → ${params.toStatus}: ${params.reason}`,
  });

  // Keep Kanban Board synchronized on every autonomous task transition
  await syncAutonomousTaskToKanban(updated.id);

  broadcastToOrganization(params.organizationId, {
    type: 'autonomous:task_updated',
    payload: {
      taskId: updated.id,
      commandId: updated.commandId,
      code: updated.code,
      fromStatus,
      toStatus: params.toStatus,
      reason: params.reason,
    },
  });

  return updated;
}

/**
 * Heartbeat & distributed lock lease renewal.
 * Only succeeds when workerId (and optional lockToken) still owns the active lock.
 */
export async function renewTaskLock(
  taskId: number,
  workerId: string,
  lockToken?: string | null,
  leaseMs = DEFAULT_LEASE_MS,
): Promise<boolean> {
  const now = new Date();
  const nextLease = new Date(now.getTime() + leaseMs);
  const conditions = [
    eq(autonomousTasks.id, taskId),
    eq(autonomousTasks.lockedBy, workerId),
    inArray(autonomousTasks.status, ['ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'REVIEW']),
  ];
  if (lockToken) {
    conditions.push(eq(autonomousTasks.lockToken, lockToken));
  }

  const [renewed] = await db
    .update(autonomousTasks)
    .set({
      lockedAt: now,
      leaseExpiresAt: nextLease,
      updatedAt: now,
    })
    .where(and(...conditions))
    .returning({ id: autonomousTasks.id, assignedAgentId: autonomousTasks.assignedAgentId });

  if (renewed?.assignedAgentId) {
    await db
      .update(agentProfiles)
      .set({ lastHeartbeatAt: now, isOnline: true })
      .where(eq(agentProfiles.id, renewed.assignedAgentId));
  }

  return Boolean(renewed);
}

/**
 * Atomically recovers tasks stranded in ACCEPTED, IN_PROGRESS, or expired-lease ASSIGNED
 * due to server restart, worker crash, stale lock/lease timeout, or orphaned null locks.
 * Conditional UPDATE guarantees concurrent workers never double-recover the same task.
 */
export async function recoverStaleLocks(
  workerId: string,
  options?: { staleLockMs?: number; recoverOtherWorkers?: boolean; organizationId?: number },
): Promise<number> {
  const staleMs = options?.staleLockMs ?? STALE_LOCK_MS;
  const recoverOtherWorkers = Boolean(options?.recoverOtherWorkers);
  const orgFilter =
    options?.organizationId !== undefined
      ? eq(autonomousTasks.organizationId, options.organizationId)
      : undefined;
  const now = new Date();
  const cutoff = new Date(now.getTime() - staleMs);

  const leaseExpiredCond = and(
    isNotNull(autonomousTasks.leaseExpiresAt),
    lt(autonomousTasks.leaseExpiresAt, now),
  );
  const legacyStaleCond = and(
    isNull(autonomousTasks.leaseExpiresAt),
    or(isNull(autonomousTasks.lockedAt), lt(autonomousTasks.lockedAt, cutoff)),
  );
  const staleActiveCondition = recoverOtherWorkers
    ? or(
        leaseExpiredCond,
        legacyStaleCond,
        isNull(autonomousTasks.lockedBy),
        ne(autonomousTasks.lockedBy, workerId),
      )
    : or(leaseExpiredCond, legacyStaleCond);

  // 1. Clear stale locks left on ASSIGNED tasks (e.g. crash between claim and ACCEPTED)
  const staleAssignedBase = recoverOtherWorkers
    ? and(
        inArray(autonomousTasks.status, ['PENDING', 'ASSIGNED']),
        isNotNull(autonomousTasks.lockedBy),
        or(ne(autonomousTasks.lockedBy, workerId), leaseExpiredCond, lt(autonomousTasks.lockedAt, cutoff)),
      )
    : and(
        inArray(autonomousTasks.status, ['PENDING', 'ASSIGNED']),
        isNotNull(autonomousTasks.lockedBy),
        or(leaseExpiredCond, lt(autonomousTasks.lockedAt, cutoff)),
      );

  const staleAssignedCond = orgFilter ? and(orgFilter, staleAssignedBase) : staleAssignedBase;

  await db
    .update(autonomousTasks)
    .set({
      lockedBy: null,
      lockToken: null,
      lockedAt: null,
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(staleAssignedCond);

  // 2. Recover stranded ACCEPTED / IN_PROGRESS tasks back to ASSIGNED
  const candidateConditions = [
    inArray(autonomousTasks.status, ['ACCEPTED', 'IN_PROGRESS']),
    staleActiveCondition,
  ];
  if (orgFilter) candidateConditions.push(orgFilter);

  const candidates = await db
    .select()
    .from(autonomousTasks)
    .where(and(...candidateConditions));

  let recovered = 0;
  for (const task of candidates) {
    const [claimed] = await db
      .update(autonomousTasks)
      .set({
        status: 'ASSIGNED',
        lockedBy: null,
        lockToken: null,
        lockedAt: null,
        leaseExpiresAt: null,
        nextRetryAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(autonomousTasks.id, task.id),
          eq(autonomousTasks.status, task.status),
          staleActiveCondition,
        ),
      )
      .returning();

    if (!claimed) continue;

    const reason = `Pemulihan otomatis tugas ${task.status} pasca-restart/timeout lease (${task.lockedBy ?? 'unowned'} -> ${workerId}).`;

    await db.insert(autonomousTaskTransitions).values({
      organizationId: task.organizationId,
      taskId: task.id,
      fromStatus: task.status,
      toStatus: 'ASSIGNED',
      reason,
      actorType: 'system',
      actorName: 'Supervision Worker',
    });

    await db
      .update(autonomousAgentRuns)
      .set({
        status: 'INTERRUPTED',
        errorText: reason,
        completedAt: now,
      })
      .where(
        and(
          eq(autonomousAgentRuns.taskId, task.id),
          eq(autonomousAgentRuns.status, 'RUNNING'),
        ),
      );

    if (task.assignedAgentId) {
      await db
        .update(agentProfiles)
        .set({
          liveState: 'Idle',
          currentActivity: `Dipulihkan ke antrean [${task.code}]`,
          lastHeartbeatAt: now,
        })
        .where(eq(agentProfiles.id, task.assignedAgentId));

      broadcastToOrganization(task.organizationId, {
        type: 'agent:updated',
        payload: {
          agentId: task.assignedAgentId,
          liveState: 'Idle',
          currentActivity: `Dipulihkan ke antrean [${task.code}]`,
        },
      });
    }

    await recordAudit({
      organizationId: task.organizationId,
      category: 'autonomous_recovery',
      action: 'task_recovered_to_assigned',
      actorName: 'Supervision Worker',
      actorRole: 'system',
      targetType: 'autonomous_task',
      targetLabel: `${task.code} — ${task.title}`,
      detail: `${task.status} → ASSIGNED: ${reason}`,
    });

    await syncAutonomousTaskToKanban(claimed.id);

    broadcastToOrganization(task.organizationId, {
      type: 'autonomous:task_updated',
      payload: {
        taskId: claimed.id,
        commandId: claimed.commandId,
        code: claimed.code,
        fromStatus: task.status,
        toStatus: 'ASSIGNED',
        reason,
      },
    });

    recovered++;
  }
  return recovered;
}

/**
 * Reconciles autonomous_commands.status consistently after any approval rejection,
 * task cancellation, or dependency invalidation so commands never deadlock in NEEDS_APPROVAL.
 */
export async function reconcileCommandStatus(
  organizationId: number,
  commandId: number,
  actorName: string,
  cancelledTaskCode?: string,
): Promise<AutonomousCommandStatus | null> {
  const [cmd] = await db
    .select()
    .from(autonomousCommands)
    .where(
      and(
        eq(autonomousCommands.id, commandId),
        eq(autonomousCommands.organizationId, organizationId),
      ),
    );
  if (!cmd) return null;

  let tasks = await db
    .select()
    .from(autonomousTasks)
    .where(eq(autonomousTasks.commandId, commandId))
    .orderBy(asc(autonomousTasks.id));

  const cancelledIds = new Set(tasks.filter((t) => t.status === 'CANCELLED').map((t) => t.id));
  if (cancelledIds.size > 0) {
    let blockedAny = false;
    for (const t of tasks) {
      if (t.status !== 'PENDING' && t.status !== 'ASSIGNED') continue;
      const deps = parseNumberArray(t.dependsOnTaskIdsJson);
      const blockedByCancelled = deps.some((depId) => cancelledIds.has(depId));
      if (blockedByCancelled) {
        await transitionTaskStatus({
          organizationId,
          taskId: t.id,
          toStatus: 'BLOCKED',
          reason: `Tugas prasyarat (${cancelledTaskCode || 'sebelumnya'}) ditolak/dibatalkan oleh Owner; memerlukan arahan ulang Owner.`,
          actorType: 'system',
          actorName: 'Autonomous State Reconciler',
          extraFields: {
            lastError: 'Prerequisite task cancelled by Owner.',
            deadLetterReason: 'Prerequisite task cancelled by Owner.',
            lockedBy: null,
            lockToken: null,
            lockedAt: null,
            leaseExpiresAt: null,
          },
        });
        blockedAny = true;
      }
    }
    if (blockedAny) {
      tasks = await db
        .select()
        .from(autonomousTasks)
        .where(eq(autonomousTasks.commandId, commandId))
        .orderBy(asc(autonomousTasks.id));
    }
  }

  if (tasks.length === 0) return cmd.status as AutonomousCommandStatus;

  const hasNeedsApproval = tasks.some((t) => t.status === 'NEEDS_APPROVAL');
  const hasRunnableOrActive = tasks.some((t) =>
    ['PENDING', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'REVIEW', 'FAILED'].includes(t.status),
  );
  const completedTasks = tasks.filter((t) => t.status === 'COMPLETED');
  const allCancelled = tasks.every((t) => t.status === 'CANCELLED');
  const hasBlocked = tasks.some((t) => t.status === 'BLOCKED');

  let nextStatus: AutonomousCommandStatus = cmd.status as AutonomousCommandStatus;
  let completionReportUpdate: string | undefined;
  let completedAtUpdate: Date | null | undefined;

  if (cmd.status === 'PAUSED') {
    return 'PAUSED';
  }

  if (hasNeedsApproval) {
    nextStatus = 'NEEDS_APPROVAL';
  } else if (allCancelled) {
    nextStatus = 'CANCELLED';
    completedAtUpdate = new Date();
    completionReportUpdate = `Perintah ${cmd.code} dibatalkan karena seluruh tugas ditolak atau dibatalkan oleh Owner (${actorName}).`;
  } else if (hasRunnableOrActive) {
    nextStatus = 'RUNNING';
  } else if (completedTasks.length > 0 && !hasBlocked) {
    nextStatus = 'RUNNING';
  } else if (hasBlocked) {
    nextStatus = 'RUNNING';
  }

  if (nextStatus !== cmd.status || completionReportUpdate !== undefined) {
    await db
      .update(autonomousCommands)
      .set({
        status: nextStatus,
        ...(completionReportUpdate !== undefined ? { completionReport: completionReportUpdate } : {}),
        ...(completedAtUpdate !== undefined ? { completedAt: completedAtUpdate } : {}),
        updatedAt: new Date(),
      })
      .where(eq(autonomousCommands.id, cmd.id));

    await recordAudit({
      organizationId,
      category: 'autonomous_command',
      action: `command_reconciled_${nextStatus.toLowerCase()}`,
      actorName,
      actorRole: 'system',
      targetType: 'autonomous_command',
      targetLabel: cmd.code,
      detail: `Rekonsiliasi status perintah: ${cmd.status} → ${nextStatus}.`,
    });

    broadcastToOrganization(organizationId, {
      type: 'autonomous:command_updated',
      payload: { commandId: cmd.id, code: cmd.code, status: nextStatus },
    });
  }

  return nextStatus;
}

export interface ClaimedTaskJob {
  command: typeof autonomousCommands.$inferSelect;
  task: typeof autonomousTasks.$inferSelect;
  allCommandTasks: Array<typeof autonomousTasks.$inferSelect>;
  lockToken: string;
}

/**
 * Distributed-safe, priority-ordered, dependency-aware, capacity-aware atomic task claiming.
 * Guarantees:
 * - Higher priorityScore (Kritis=4 > Tinggi=3 > Sedang=2 > Rendah=1) runs first.
 * - Respects exponential backoff (`nextRetryAt <= NOW()`).
 * - Respects org-wide `maxConcurrentTasks` AND per-agent `maxConcurrentTasks` capacity.
 * - Strict dependency ordering: all `dependsOnTaskIds` must be `COMPLETED`.
 * - Atomic PostgreSQL conditional UPDATE with unique `lockToken` + `leaseExpiresAt` + `executionAttempt + 1`
 *   so two workers/agents can NEVER claim the same task simultaneously.
 */
export async function acquireNextRunnableTask(
  workerId: string,
  options?: { leaseMs?: number; organizationId?: number; excludeTaskIds?: number[] },
): Promise<ClaimedTaskJob | null> {
  const leaseMs = options?.leaseMs ?? DEFAULT_LEASE_MS;
  const excludeSet = new Set(options?.excludeTaskIds ?? []);

  const cmdWhere = options?.organizationId
    ? and(
        eq(autonomousCommands.status, 'RUNNING'),
        eq(autonomousCommands.organizationId, options.organizationId),
      )
    : eq(autonomousCommands.status, 'RUNNING');

  const runningCommands = await db
    .select()
    .from(autonomousCommands)
    .where(cmdWhere)
    .orderBy(asc(autonomousCommands.createdAt));

  if (runningCommands.length === 0) return null;

  const cmdById = new Map(runningCommands.map((c) => [c.id, c]));
  const orgIds = Array.from(new Set(runningCommands.map((c) => c.organizationId)));
  const now = new Date();
  const cutoff = new Date(now.getTime() - STALE_LOCK_MS);

  for (const orgId of orgIds) {
    const control = await getOrCreateControlState(orgId);
    if (control.isPaused || control.emergencyStopped) continue;

    const orgRunningCmdIds = runningCommands
      .filter((c) => c.organizationId === orgId)
      .map((c) => c.id);
    if (orgRunningCmdIds.length === 0) continue;

    // Fetch all tasks of running commands + active agents for this org
    const [allOrgCmdTasks, activeAgents, orgInFlightTasks] = await Promise.all([
      db
        .select()
        .from(autonomousTasks)
        .where(inArray(autonomousTasks.commandId, orgRunningCmdIds))
        .orderBy(desc(autonomousTasks.priorityScore), asc(autonomousTasks.id)),
      db
        .select()
        .from(agentProfiles)
        .where(
          and(
            eq(agentProfiles.organizationId, orgId),
            eq(agentProfiles.status, 'Aktif'),
          ),
        ),
      db
        .select({
          id: autonomousTasks.id,
          assignedAgentId: autonomousTasks.assignedAgentId,
          status: autonomousTasks.status,
          lockedBy: autonomousTasks.lockedBy,
          leaseExpiresAt: autonomousTasks.leaseExpiresAt,
          lockedAt: autonomousTasks.lockedAt,
        })
        .from(autonomousTasks)
        .where(
          and(
            eq(autonomousTasks.organizationId, orgId),
            or(
              inArray(autonomousTasks.status, ['ACCEPTED', 'IN_PROGRESS']),
              and(
                inArray(autonomousTasks.status, ['PENDING', 'ASSIGNED']),
                isNotNull(autonomousTasks.lockedBy),
                or(gt(autonomousTasks.leaseExpiresAt, now), gt(autonomousTasks.lockedAt, cutoff)),
              ),
            ),
          ),
        ),
    ]);

    const maxOrgConcurrency = Math.max(1, control.maxConcurrentTasks);
    if (orgInFlightTasks.length >= maxOrgConcurrency) {
      continue;
    }

    const agentMap = new Map(activeAgents.map((a) => [a.id, a]));
    const activeCountByAgent = new Map<number, number>();
    for (const active of orgInFlightTasks) {
      if (active.assignedAgentId) {
        activeCountByAgent.set(
          active.assignedAgentId,
          (activeCountByAgent.get(active.assignedAgentId) ?? 0) + 1,
        );
      }
    }

    // Group tasks by command to evaluate dependency graphs accurately
    const tasksByCommand = new Map<number, Array<typeof autonomousTasks.$inferSelect>>();
    const completedIdsByCommand = new Map<number, Set<number>>();
    for (const t of allOrgCmdTasks) {
      const list = tasksByCommand.get(t.commandId) ?? [];
      list.push(t);
      tasksByCommand.set(t.commandId, list);
      if (t.status === 'COMPLETED') {
        const set = completedIdsByCommand.get(t.commandId) ?? new Set<number>();
        set.add(t.id);
        completedIdsByCommand.set(t.commandId, set);
      }
    }

    // Iterate globally across all running commands in strict priority order!
    for (const task of allOrgCmdTasks) {
      if (excludeSet.has(task.id)) continue;
      if (task.status !== 'PENDING' && task.status !== 'ASSIGNED') continue;
      if (!task.assignedAgentId) continue;

      // Respect exponential backoff schedule
      if (task.nextRetryAt && task.nextRetryAt > now) continue;

      // Skip already actively locked tasks
      const hasActiveLease =
        task.leaseExpiresAt !== null
          ? task.leaseExpiresAt > now
          : task.lockedAt !== null && task.lockedAt > cutoff;
      if (task.lockedBy && hasActiveLease) continue;

      // Enforce per-agent availability & capacity (prevents same agent claiming > maxConcurrentTasks)
      const agent = agentMap.get(task.assignedAgentId);
      if (!agent || !agent.isOnline) continue;
      const agentActive = activeCountByAgent.get(agent.id) ?? 0;
      const agentCapacity = Math.max(1, agent.maxConcurrentTasks ?? 1);
      if (agentActive >= agentCapacity) continue;

      // Enforce strict dependency ordering
      const completedIds = completedIdsByCommand.get(task.commandId) ?? new Set<number>();
      const deps = parseNumberArray(task.dependsOnTaskIdsJson);
      const depsSatisfied = deps.every((depId) => completedIds.has(depId));
      if (!depsSatisfied) continue;

      // Atomic distributed-safe claim in PostgreSQL with transaction-scoped advisory locks
      // so concurrent workers can NEVER violate org concurrency, per-agent capacity, or double-claim a task.
      const lockToken = crypto.randomUUID();
      const claimNow = new Date();
      const claimCutoff = new Date(claimNow.getTime() - STALE_LOCK_MS);
      const leaseExpiresAt = new Date(claimNow.getTime() + leaseMs);

      const locked = await db.transaction(async (tx) => {
        // Lock org-level concurrency slot & agent-level capacity slot for the ~5ms claim transaction
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${orgId})`);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${orgId * 1_000_000 + agent.id})`);

        const liveInFlight = await tx
          .select({
            id: autonomousTasks.id,
            assignedAgentId: autonomousTasks.assignedAgentId,
          })
          .from(autonomousTasks)
          .where(
            and(
              eq(autonomousTasks.organizationId, orgId),
              or(
                inArray(autonomousTasks.status, ['ACCEPTED', 'IN_PROGRESS']),
                and(
                  inArray(autonomousTasks.status, ['PENDING', 'ASSIGNED']),
                  isNotNull(autonomousTasks.lockedBy),
                  or(
                    gt(autonomousTasks.leaseExpiresAt, claimNow),
                    gt(autonomousTasks.lockedAt, claimCutoff),
                  ),
                ),
              ),
            ),
          );

        if (liveInFlight.length >= maxOrgConcurrency) {
          return null;
        }
        const liveAgentCount = liveInFlight.filter((r) => r.assignedAgentId === agent.id).length;
        if (liveAgentCount >= agentCapacity) {
          return null;
        }

        const [claimedRow] = await tx
          .update(autonomousTasks)
          .set({
            lockedBy: workerId,
            lockToken,
            lockedAt: claimNow,
            leaseExpiresAt,
            executionAttempt: sql`${autonomousTasks.executionAttempt} + 1`,
            updatedAt: claimNow,
          })
          .where(
            and(
              eq(autonomousTasks.id, task.id),
              inArray(autonomousTasks.status, ['PENDING', 'ASSIGNED']),
              or(isNull(autonomousTasks.nextRetryAt), lte(autonomousTasks.nextRetryAt, claimNow)),
              or(
                isNull(autonomousTasks.leaseExpiresAt),
                lt(autonomousTasks.leaseExpiresAt, claimNow),
              ),
              or(isNull(autonomousTasks.lockedAt), lt(autonomousTasks.lockedAt, claimCutoff)),
            ),
          )
          .returning();

        return claimedRow ?? null;
      });

      if (locked) {
        const command = cmdById.get(task.commandId)!;
        const allCommandTasks = (tasksByCommand.get(task.commandId) ?? []).sort((a, b) => a.id - b.id);
        return { command, task: locked, allCommandTasks, lockToken };
      }
    }
  }

  return null;
}

/**
 * Claims up to `maxCount` runnable tasks across available agents for true parallel execution.
 */
export async function acquireRunnableTasksBatch(
  workerId: string,
  maxCount: number,
  options?: { leaseMs?: number; organizationId?: number; excludeTaskIds?: number[] },
): Promise<ClaimedTaskJob[]> {
  const claimed: ClaimedTaskJob[] = [];
  const excluded = new Set(options?.excludeTaskIds ?? []);
  const limit = Math.max(1, Math.min(10, maxCount));

  for (let i = 0; i < limit; i++) {
    const job = await acquireNextRunnableTask(workerId, {
      leaseMs: options?.leaseMs,
      organizationId: options?.organizationId,
      excludeTaskIds: Array.from(excluded),
    });
    if (!job) break;
    excluded.add(job.task.id);
    claimed.push(job);
  }
  return claimed;
}

export async function releaseTaskLock(
  taskId: number,
  workerId?: string,
  lockToken?: string | null,
) {
  const conditions = [eq(autonomousTasks.id, taskId)];
  if (workerId) conditions.push(eq(autonomousTasks.lockedBy, workerId));
  if (lockToken) conditions.push(eq(autonomousTasks.lockToken, lockToken));

  await db
    .update(autonomousTasks)
    .set({
      lockedBy: null,
      lockToken: null,
      lockedAt: null,
      leaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(and(...conditions));
}
