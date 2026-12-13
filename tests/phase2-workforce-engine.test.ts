import 'dotenv/config';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { db } from '../src/db/index.ts';
import {
  activityEvents,
  agentMemories,
  agentProfiles,
  aiUsageLogs,
  auditEvents,
  autonomousAgentRuns,
  autonomousCommands,
  autonomousControlState,
  autonomousTasks,
  autonomousTaskTransitions,
  channels,
  documents,
  jobRoles,
  knowledgeEmbeddings,
  memberships,
  messages,
  offices,
  organizations,
  projectTasks,
  projects,
  supervisionLogs,
  taskHandoffs,
  users,
} from '../src/db/schema.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import { apiRouter } from '../src/server/routes.ts';
import {
  estimateCostUsd,
  recordAiUsage,
  reserveCommandStepAtomic,
} from '../src/server/autonomous/auditService.ts';
import {
  executeAutonomousTask,
  type TaskExecutionHandler,
} from '../src/server/autonomous/agentRuntime.ts';
import {
  dispatchParallelRunnableTasks,
  handleFailedTask,
  waitForInFlightExecutions,
} from '../src/server/autonomous/supervisionEngine.ts';
import {
  acquireNextRunnableTask,
  computeExponentialBackoffMs,
  priorityToScore,
  recoverStaleLocks,
  releaseTaskLock,
  renewTaskLock,
  transitionTaskStatus,
} from '../src/server/autonomous/taskQueue.ts';

interface TestResult {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
}

const results: TestResult[] = [];

async function runCase(id: string, name: string, fn: () => Promise<string>) {
  try {
    const detail = await fn();
    results.push({ id, name, passed: true, detail });
    console.log(`PASS [${id}] ${name} — ${detail}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ id, name, passed: false, detail });
    console.error(`FAIL [${id}] ${name} — ${detail}`);
  }
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const runSuffix = `p2_${Date.now().toString(36)}`;

  // 1. Create a 100% isolated temporary organization for deterministic Phase 2 engine tests
  const [testOrg] = await db
    .insert(organizations)
    .values({
      name: `Phase2 Test Org ${runSuffix}`,
      industry: 'Teknologi',
      ownerEmail: `owner_${runSuffix}@test.local`,
    })
    .returning();

  const [testOffice] = await db
    .insert(offices)
    .values({
      organizationId: testOrg.id,
      code: `OFF-${runSuffix.slice(-5).toUpperCase()}`,
      name: 'Kantor Uji Fase 2',
      city: 'Jakarta',
      country: 'Indonesia',
      address: 'Jl. Uji Persisten No. 2',
      isHeadquarters: true,
    })
    .returning();

  const [testRole] = await db
    .insert(jobRoles)
    .values({
      organizationId: testOrg.id,
      name: 'Specialist Tester',
      department: 'Engineering',
      accentColor: '#14B8A6',
      defaultSkillsJson: '["Testing"]',
      responsibilities: 'Pengujian engine otonom Fase 2',
    })
    .returning();

  const [testControl] = await db
    .insert(autonomousControlState)
    .values({
      organizationId: testOrg.id,
      isPaused: true, // Keep paused whenever a test isn't actively running so live dev server never interferes
      emergencyStopped: false,
      maxConcurrentTasks: 3,
      updatedByName: 'Phase2TestRunner',
    })
    .returning();

  const [testProject] = await db
    .insert(projects)
    .values({
      organizationId: testOrg.id,
      officeId: testOffice.id,
      code: `PRJ-${runSuffix.slice(-6).toUpperCase()}`,
      name: 'Proyek Uji Workforce Engine Fase 2',
      summary: 'Proyek terisolasi untuk verifikasi eksekusi paralel & Kanban sync',
      status: 'Berjalan',
      departmentScope: 'Engineering',
      targetDate: '2026-12-31',
    })
    .returning();

  const [testChannel] = await db
    .insert(channels)
    .values({
      organizationId: testOrg.id,
      officeId: testOffice.id,
      slug: `ch-${runSuffix}`,
      name: 'Channel Uji Fase 2',
      channelType: 'project',
      projectId: testProject.id,
      department: 'Engineering',
      description: 'Channel terisolasi untuk pengujian Fase 2',
      isPrivate: false,
    })
    .returning();

  const createTestAgent = async (idx: number, maxCap = 1) => {
    const [ag] = await db
      .insert(agentProfiles)
      .values({
        organizationId: testOrg.id,
        jobRoleId: testRole.id,
        code: `AGT-P2-${idx}`,
        name: `Agen Uji Paralel ${idx}`,
        roleTitle: `Specialist ${idx}`,
        department: 'Engineering',
        description: `Agen uji terisolasi #${idx}`,
        systemInstructions: 'Lakukan analisis teknis terstruktur.',
        liveState: 'Idle',
        status: 'Aktif',
        isOnline: true,
        maxConcurrentTasks: maxCap,
        skillsJson: '["Analisis","Testing"]',
        toolsJson: '["Spec Builder"]',
        dataPermissionsJson: '["Proyek Uji"]',
        actionPermissionsJson: '["Susun Dokumen"]',
        requiresOwnerApprovalForJson: '[]',
        officeZone: 'ai_station',
        currentActivity: 'Siaga pengujian Fase 2',
      })
      .returning();
    return ag;
  };

  const agent1 = await createTestAgent(1, 1);
  const agent2 = await createTestAgent(2, 1);
  const agent3 = await createTestAgent(3, 1);

  const setTestOrgActive = async (active: boolean, maxConcurrentTasks = 3) => {
    await db
      .update(autonomousControlState)
      .set({
        isPaused: !active,
        emergencyStopped: false,
        maxConcurrentTasks,
        updatedAt: new Date(),
      })
      .where(eq(autonomousControlState.id, testControl.id));
  };

  let cmdSeq = 0;
  const createTestCommand = async (
    label: string,
    opts?: { status?: string; maxSteps?: number; maxBudgetUsd?: string },
  ) => {
    cmdSeq += 1;
    const [cmd] = await db
      .insert(autonomousCommands)
      .values({
        organizationId: testOrg.id,
        officeId: testOffice.id,
        projectId: testProject.id,
        channelId: testChannel.id,
        code: `CMD-P2-${cmdSeq}`,
        idempotencyKey: `idem-cmd-${runSuffix}-${cmdSeq}`,
        commandText: `Perintah uji ${label}`,
        objective: `Tujuan uji ${label}`,
        priority: 'Tinggi',
        status: opts?.status ?? 'RUNNING',
        acceptanceCriteriaJson: '["Deliverable valid"]',
        planSummary: `Rencana uji ${label}`,
        maxBudgetUsd: opts?.maxBudgetUsd ?? '2.000000',
        maxSteps: opts?.maxSteps ?? 20,
        createdByName: 'Owner Uji Fase 2',
      })
      .returning();
    return cmd;
  };

  let taskSeq = 0;
  const createTestTask = async (
    commandId: number,
    agentId: number,
    opts?: {
      title?: string;
      status?: string;
      priority?: 'Rendah' | 'Sedang' | 'Tinggi' | 'Kritis';
      dependsOnTaskIds?: number[];
      timeoutMs?: number;
      maxRetries?: number;
      retryCount?: number;
      nextRetryAt?: Date | null;
      lockedBy?: string | null;
      lockToken?: string | null;
      lockedAt?: Date | null;
      leaseExpiresAt?: Date | null;
    },
  ) => {
    taskSeq += 1;
    const prio = opts?.priority ?? 'Sedang';
    const [t] = await db
      .insert(autonomousTasks)
      .values({
        organizationId: testOrg.id,
        commandId,
        projectId: testProject.id,
        channelId: testChannel.id,
        code: `TSK-P2-${taskSeq}`,
        idempotencyKey: `idem-task-${runSuffix}-${taskSeq}`,
        title: opts?.title ?? `Tugas Uji ${taskSeq}`,
        description: `Deskripsi tugas uji #${taskSeq}`,
        instructions: `Jalankan pengujian #${taskSeq}`,
        acceptanceCriteria: 'Hasil lengkap dan valid',
        expectedOutput: 'Laporan terstruktur',
        assignedAgentId: agentId,
        dependsOnTaskIdsJson: JSON.stringify(opts?.dependsOnTaskIds ?? []),
        status: opts?.status ?? 'ASSIGNED',
        priority: prio,
        priorityScore: priorityToScore(prio),
        autonomyLevel: 1,
        requiresApproval: false,
        retryCount: opts?.retryCount ?? 0,
        maxRetries: opts?.maxRetries ?? 2,
        nextRetryAt: opts?.nextRetryAt ?? null,
        timeoutMs: opts?.timeoutMs ?? 15_000,
        lockedBy: opts?.lockedBy ?? null,
        lockToken: opts?.lockToken ?? null,
        lockedAt: opts?.lockedAt ?? null,
        leaseExpiresAt: opts?.leaseExpiresAt ?? null,
        deadlineAt: new Date(Date.now() + 60 * 60 * 1000),
      })
      .returning();
    return t;
  };

  const pauseCommand = async (commandId: number) => {
    await db
      .update(autonomousCommands)
      .set({ status: 'PAUSED', updatedAt: new Date() })
      .where(eq(autonomousCommands.id, commandId));
  };

  // For Test 10: real org HTTP RBAC verification
  const [prodOrg] = await db.select().from(organizations).limit(1);
  assert.ok(prodOrg, 'Production seeded organization must exist');
  const [prodOffice] = await db
    .select()
    .from(offices)
    .where(eq(offices.organizationId, prodOrg.id))
    .limit(1);
  const [prodOwnerMember] = await db
    .select()
    .from(memberships)
    .where(and(eq(memberships.organizationId, prodOrg.id), eq(memberships.isOwner, true)))
    .limit(1);
  const [prodOwnerUser] = prodOwnerMember.userId
    ? await db.select().from(users).where(eq(users.id, prodOwnerMember.userId))
    : [null];
  const [prodOrigControl] = await db
    .select()
    .from(autonomousControlState)
    .where(eq(autonomousControlState.organizationId, prodOrg.id));
  const prodRoles = await db.select().from(jobRoles).where(eq(jobRoles.organizationId, prodOrg.id));
  const prodStaffRole = prodRoles.find((r) => r.name.toLowerCase() !== 'owner') ?? prodRoles[0];

  const prodCleanup = {
    userIds: [] as number[],
    memberIds: [] as number[],
  };

  let httpServer: http.Server | null = null;
  const origVerifyIdToken = adminAuth.verifyIdToken.bind(adminAuth);

  try {
    // =========================================================================
    // TEST 1: Multi-agent parallel execution
    // =========================================================================
    await runCase('1', 'Beberapa agent mengeksekusi tugas berbeda secara paralel', async () => {
      const cmd = await createTestCommand('T1-Parallel');
      try {
        const t1 = await createTestTask(cmd.id, agent1.id, { title: 'Paralel Riset 1', priority: 'Tinggi' });
        const t2 = await createTestTask(cmd.id, agent2.id, { title: 'Paralel Desain 2', priority: 'Tinggi' });
        const t3 = await createTestTask(cmd.id, agent3.id, { title: 'Paralel Teknis 3', priority: 'Tinggi' });

        const timings = new Map<number, { start: number; end: number }>();
        const parallelExecutor: TaskExecutionHandler = async ({ task }) => {
          const start = Date.now();
          await sleep(1800);
          const end = Date.now();
          timings.set(task.id, { start, end });
          return {
            workPlan: `Rencana paralel ${task.code}`,
            deliverable: `Hasil deliverable paralel lengkap untuk ${task.code}`,
            chatUpdate: `Selesai paralel ${task.code}`,
            artifactTitle: `Artifak ${task.code}`,
            artifactSummary: 'Ringkasan artifak paralel',
            memoryNote: 'Catatan memori paralel',
            usedTools: ['Spec Builder'],
            needsHandoff: false,
            promptTokens: 120,
            completionTokens: 80,
          };
        };

        await setTestOrgActive(true, 3);
        const wallStart = Date.now();
        const dispatched = await dispatchParallelRunnableTasks({
          workerId: `p2-par-${runSuffix}`,
          organizationId: testOrg.id,
          maxBatch: 3,
          executeOptions: { executor: parallelExecutor, leaseMs: 10_000, heartbeatIntervalMs: 5_000 },
        });
        await waitForInFlightExecutions();
        const wallMs = Date.now() - wallStart;

        assert.equal(dispatched.length, 3, `Expected 3 tasks dispatched in parallel, got ${dispatched.length}`);
        assert.equal(timings.size, 3, 'All 3 parallel executors must have run');

        const starts = Array.from(timings.values()).map((x) => x.start);
        const ends = Array.from(timings.values()).map((x) => x.end);
        const maxStart = Math.max(...starts);
        const minEnd = Math.min(...ends);
        assert.ok(
          maxStart < minEnd,
          `Expected overlapping execution windows (maxStart=${maxStart} < minEnd=${minEnd})`,
        );

        const dbTasks = await db
          .select()
          .from(autonomousTasks)
          .where(inArray(autonomousTasks.id, [t1.id, t2.id, t3.id]));
        for (const row of dbTasks) {
          assert.equal(row.status, 'REVIEW', `Task ${row.code} should be in REVIEW, got ${row.status}`);
          assert.equal(row.executionAttempt, 1, `Task ${row.code} should have executionAttempt=1`);
          assert.ok(row.totalDurationMs >= 350, `Task ${row.code} duration should be recorded`);
        }

        return `3 agen selesai paralel bersamaan (overlap=${minEnd - maxStart}ms, wall=${wallMs}ms)`;
      } finally {
        await setTestOrgActive(false, 3);
        await pauseCommand(cmd.id);
      }
    });

    // =========================================================================
    // TEST 2: Same task cannot be claimed by two workers/agents simultaneously + per-agent capacity
    // =========================================================================
    await runCase('2', 'Tugas yang sama tidak dapat diklaim 2 worker/agent bersamaan & kapasitas agen ditegakkan', async () => {
      const cmd = await createTestCommand('T2-NoDoubleClaim');
      try {
        const contestedTask = await createTestTask(cmd.id, agent1.id, {
          title: 'Tugas Kontestasi Lock',
          priority: 'Kritis',
        });
        const secondForSameAgent = await createTestTask(cmd.id, agent1.id, {
          title: 'Tugas Kedua Agen 1 (Harus Antre)',
          priority: 'Tinggi',
        });
        const taskForOtherAgent = await createTestTask(cmd.id, agent2.id, {
          title: 'Tugas Agen 2 (Boleh Jalan)',
          priority: 'Sedang',
        });

        await setTestOrgActive(true, 3);
        // Race 5 concurrent claimers against the exact same queue; first task is Kritis (contestedTask)
        const raceResults = await Promise.all([
          acquireNextRunnableTask('worker-A', { organizationId: testOrg.id }),
          acquireNextRunnableTask('worker-B', { organizationId: testOrg.id }),
          acquireNextRunnableTask('worker-C', { organizationId: testOrg.id }),
          acquireNextRunnableTask('worker-D', { organizationId: testOrg.id }),
          acquireNextRunnableTask('worker-E', { organizationId: testOrg.id }),
        ]);

        const claimedForContested = raceResults.filter((r) => r?.task.id === contestedTask.id);
        const claimedForSameAgentSecond = raceResults.filter((r) => r?.task.id === secondForSameAgent.id);
        const claimedForOther = raceResults.filter((r) => r?.task.id === taskForOtherAgent.id);

        assert.equal(
          claimedForContested.length,
          1,
          `Contested task must be claimed strictly once, got ${claimedForContested.length}`,
        );
        assert.equal(
          claimedForSameAgentSecond.length,
          0,
          `Agent 1 has maxConcurrentTasks=1, so second task must NOT be claimed concurrently`,
        );
        assert.equal(
          claimedForOther.length,
          1,
          `Agent 2 task must be claimed strictly once, got ${claimedForOther.length}`,
        );

        const [dbContested] = await db
          .select()
          .from(autonomousTasks)
          .where(eq(autonomousTasks.id, contestedTask.id));
        assert.equal(dbContested.executionAttempt, 1);
        assert.ok(dbContested.lockToken, 'lockToken must be set');
        assert.ok(dbContested.lockedBy, 'lockedBy must be set');

        await releaseTaskLock(
          contestedTask.id,
          claimedForContested[0]!.task.lockedBy!,
          claimedForContested[0]!.lockToken,
        );
        await releaseTaskLock(
          taskForOtherAgent.id,
          claimedForOther[0]!.task.lockedBy!,
          claimedForOther[0]!.lockToken,
        );

        return `5 worker race -> 1 pemenang untuk ${contestedTask.code}, 0 double-claim, kapasitas agen1=1 ditegakkan`;
      } finally {
        await setTestOrgActive(false, 3);
        await pauseCommand(cmd.id);
      }
    });

    // =========================================================================
    // TEST 3: Lock stays safe & renewed via heartbeat + stale token fenced
    // =========================================================================
    await runCase('3', 'Lock tetap aman, diperbarui heartbeat selama eksekusi, dan menolak stale token', async () => {
      const cmd = await createTestCommand('T3-LockRenewal');
      try {
        const task = await createTestTask(cmd.id, agent1.id, {
          title: 'Tugas Panjang Uji Heartbeat Lease',
          priority: 'Tinggi',
        });

        await setTestOrgActive(true, 2);
        const claimed = await acquireNextRunnableTask('worker-lease-1', {
          organizationId: testOrg.id,
          leaseMs: 1200,
        });
        await setTestOrgActive(false, 2);
        assert.ok(claimed && claimed.task.id === task.id, 'Task must be claimed');
        assert.ok(claimed.task.leaseExpiresAt, 'leaseExpiresAt must be set on claim');
        const initialLeaseMs = claimed.task.leaseExpiresAt.getTime();

        // Verify impostor worker cannot renew lock or overwrite status
        const badRenew = await renewTaskLock(task.id, 'impostor-worker', 'fake-token', 10_000);
        assert.equal(badRenew, false, 'Impostor renewTaskLock must return false');

        const fencedTransition = await transitionTaskStatus({
          organizationId: testOrg.id,
          taskId: task.id,
          toStatus: 'FAILED',
          reason: 'Percobaan stale worker',
          actorType: 'system',
          actorName: 'StaleWorker',
          expectedLockToken: 'stale-wrong-token',
        });
        assert.equal(fencedTransition, null, 'Stale lockToken transition must be refused (fenced)');

        let observedLeaseAfterHeartbeat = 0;
        const renewingExecutor: TaskExecutionHandler = async ({ task: t }) => {
          await sleep(420);
          const [midRow] = await db
            .select({ leaseExpiresAt: autonomousTasks.leaseExpiresAt })
            .from(autonomousTasks)
            .where(eq(autonomousTasks.id, t.id));
          observedLeaseAfterHeartbeat = midRow?.leaseExpiresAt?.getTime() ?? 0;
          return {
            workPlan: 'Plan lease test',
            deliverable: 'Deliverable selesai setelah heartbeat renewal',
            chatUpdate: 'Heartbeat renewal berhasil',
            artifactTitle: 'Artifak Heartbeat',
            artifactSummary: 'Terjaga aman selama eksekusi',
            memoryNote: 'Lease aktif diperbarui',
            usedTools: ['Spec Builder'],
            needsHandoff: false,
            promptTokens: 90,
            completionTokens: 60,
          };
        };

        await executeAutonomousTask(claimed.command, claimed.task, claimed.allCommandTasks, {
          executor: renewingExecutor,
          leaseMs: 1200,
          heartbeatIntervalMs: 120,
        });

        assert.ok(
          observedLeaseAfterHeartbeat > initialLeaseMs,
          `Expected leaseExpiresAt (${observedLeaseAfterHeartbeat}) > initial (${initialLeaseMs})`,
        );

        const [finalRow] = await db
          .select()
          .from(autonomousTasks)
          .where(eq(autonomousTasks.id, task.id));
        assert.equal(finalRow.status, 'REVIEW');
        assert.equal(finalRow.lockToken, null, 'lockToken must be released after execution');

        return `Lease diperpanjang +${observedLeaseAfterHeartbeat - initialLeaseMs}ms via heartbeat, impostor & stale token ditolak`;
      } finally {
        await setTestOrgActive(false, 3);
        await pauseCommand(cmd.id);
      }
    });

    // =========================================================================
    // TEST 4: Timeout cancellation via AbortController & clean recovery
    // =========================================================================
    await runCase('4', 'Agent yang timeout dibatalkan via AbortController dan dipulihkan dengan benar', async () => {
      const cmd = await createTestCommand('T4-Timeout');
      try {
        const task = await createTestTask(cmd.id, agent2.id, {
          title: 'Tugas Uji Timeout Pembatalan',
          timeoutMs: 400,
          maxRetries: 2,
        });

        await setTestOrgActive(true, 2);
        const claimed = await acquireNextRunnableTask('worker-timeout-1', {
          organizationId: testOrg.id,
        });
        await setTestOrgActive(false, 2);
        assert.ok(claimed && claimed.task.id === task.id);

        let abortedBySignal = false;
        let executorStartedAt = 0;
        let executorAbortedAt = 0;
        const hangingExecutor: TaskExecutionHandler = async ({ signal }) => {
          executorStartedAt = Date.now();
          return new Promise((_resolve, reject) => {
            const timer = setTimeout(() => {
              reject(new Error('Should have been aborted by AbortController'));
            }, 5000);
            signal.addEventListener(
              'abort',
              () => {
                abortedBySignal = true;
                executorAbortedAt = Date.now();
                clearTimeout(timer);
                reject(signal.reason ?? new Error('Aborted'));
              },
              { once: true },
            );
          });
        };

        await executeAutonomousTask(claimed.command, claimed.task, claimed.allCommandTasks, {
          executor: hangingExecutor,
          leaseMs: 10_000,
          heartbeatIntervalMs: 5_000,
        });
        const elapsed = executorAbortedAt - executorStartedAt;

        assert.equal(abortedBySignal, true, 'AbortController signal must fire on timeout');
        assert.ok(
          elapsed >= 350 && elapsed < 1500,
          `Timeout cancellation must abort executor promptly (~400ms), took ${elapsed}ms`,
        );

        const [failedRow] = await db
          .select()
          .from(autonomousTasks)
          .where(eq(autonomousTasks.id, task.id));
        assert.equal(failedRow.status, 'FAILED');
        assert.equal(failedRow.lockToken, null);
        assert.equal(failedRow.lockedBy, null);

        const runs = await db
          .select()
          .from(autonomousAgentRuns)
          .where(eq(autonomousAgentRuns.taskId, task.id));
        assert.ok(
          runs.some((r) => r.status === 'TIMEOUT'),
          'autonomous_agent_runs must record status=TIMEOUT',
        );

        // Recover via handleFailedTask (schedules backoff retry)
        await handleFailedTask(cmd, failedRow);
        const [retriedRow] = await db
          .select()
          .from(autonomousTasks)
          .where(eq(autonomousTasks.id, task.id));
        assert.equal(retriedRow.status, 'ASSIGNED');
        assert.equal(retriedRow.retryCount, 1);
        assert.ok(retriedRow.nextRetryAt && retriedRow.nextRetryAt.getTime() > Date.now());

        return `AbortController membatalkan dalam ${elapsed}ms -> run=TIMEOUT -> task=FAILED -> dipulihkan ke ASSIGNED (retry #1)`;
      } finally {
        await setTestOrgActive(false, 3);
        await pauseCommand(cmd.id);
      }
    });

    // =========================================================================
    // TEST 5: Server restart recovery
    // =========================================================================
    await runCase('5', 'Tugas dapat dilanjutkan setelah server restart', async () => {
      const cmd = await createTestCommand('T5-Restart');
      try {
        const past = new Date(Date.now() - 5_000);
        const tAccepted = await createTestTask(cmd.id, agent1.id, {
          title: 'Tugas Terputus di ACCEPTED',
          status: 'ACCEPTED',
          lockedBy: 'old-crashed-worker-pid',
          lockToken: 'old-tok-acc',
          lockedAt: past,
          leaseExpiresAt: new Date(Date.now() + 30_000),
        });
        const tInProgress = await createTestTask(cmd.id, agent2.id, {
          title: 'Tugas Terputus di IN_PROGRESS',
          status: 'IN_PROGRESS',
          lockedBy: 'old-crashed-worker-pid',
          lockToken: 'old-tok-inp',
          lockedAt: past,
          leaseExpiresAt: new Date(Date.now() + 30_000),
        });

        const [orphanRun] = await db
          .insert(autonomousAgentRuns)
          .values({
            organizationId: testOrg.id,
            commandId: cmd.id,
            taskId: tInProgress.id,
            projectId: testProject.id,
            agentId: agent2.id,
            agentName: agent2.name,
            model: 'gemini-4-hydrogen',
            inputSummary: 'Interrupted run',
            status: 'RUNNING',
          })
          .returning();

        // Simulate freshly restarted server worker running startup recovery
        const recovered = await recoverStaleLocks('fresh-restarted-worker', {
          recoverOtherWorkers: true,
          organizationId: testOrg.id,
        });
        assert.equal(recovered, 2, `Expected exactly 2 tasks recovered on restart, got ${recovered}`);

        const rowsAfter = await db
          .select()
          .from(autonomousTasks)
          .where(inArray(autonomousTasks.id, [tAccepted.id, tInProgress.id]));
        for (const r of rowsAfter) {
          assert.equal(r.status, 'ASSIGNED', `Recovered task ${r.code} must be ASSIGNED`);
          assert.equal(r.lockedBy, null);
          assert.equal(r.lockToken, null);
          assert.equal(r.leaseExpiresAt, null);
        }

        const [runAfter] = await db
          .select()
          .from(autonomousAgentRuns)
          .where(eq(autonomousAgentRuns.id, orphanRun.id));
        assert.equal(runAfter.status, 'INTERRUPTED');

        // New worker can claim & resume cleanly
        await setTestOrgActive(true, 2);
        const resumed = await acquireNextRunnableTask('fresh-restarted-worker', {
          organizationId: testOrg.id,
        });
        assert.ok(resumed && [tAccepted.id, tInProgress.id].includes(resumed.task.id));
        await releaseTaskLock(resumed.task.id, resumed.task.lockedBy!, resumed.lockToken);

        return `${recovered} tugas (ACCEPTED & IN_PROGRESS) pulih atomik, run yatim=INTERRUPTED, worker baru langsung klaim ulang`;
      } finally {
        await setTestOrgActive(false, 3);
        await pauseCommand(cmd.id);
      }
    });

    // =========================================================================
    // TEST 6: Exponential backoff without duplicate execution + Dead-Letter Queue
    // =========================================================================
    await runCase('6', 'Retry memakai exponential backoff tanpa eksekusi ganda & Dead-Letter Queue aktif', async () => {
      const b1 = computeExponentialBackoffMs(1);
      const b2 = computeExponentialBackoffMs(2);
      const b3 = computeExponentialBackoffMs(3);
      assert.ok(b1 < b2 && b2 < b3, `Backoff must increase exponentially: ${b1} < ${b2} < ${b3}`);

      const cmd = await createTestCommand('T6-BackoffDLQ');
      try {
        const task = await createTestTask(cmd.id, agent3.id, {
          title: 'Tugas Uji Backoff & DLQ',
          status: 'FAILED',
          maxRetries: 1,
          retryCount: 0,
        });

        // 1st failure -> schedules retry #1 with future nextRetryAt
        await handleFailedTask(cmd, task);
        const [afterFirst] = await db
          .select()
          .from(autonomousTasks)
          .where(eq(autonomousTasks.id, task.id));
        assert.equal(afterFirst.status, 'ASSIGNED');
        assert.equal(afterFirst.retryCount, 1);
        assert.ok(afterFirst.nextRetryAt && afterFirst.nextRetryAt.getTime() > Date.now());

        // While inside backoff window, worker MUST NOT claim it
        await setTestOrgActive(true, 2);
        const earlyClaim = await acquireNextRunnableTask('worker-backoff-early', {
          organizationId: testOrg.id,
        });
        assert.equal(earlyClaim, null, 'Task inside backoff window must NOT be claimed prematurely');

        // Expire backoff window -> now claimable strictly once
        await db
          .update(autonomousTasks)
          .set({ nextRetryAt: new Date(Date.now() - 1000) })
          .where(eq(autonomousTasks.id, task.id));

        const [claim1, claim2] = await Promise.all([
          acquireNextRunnableTask('worker-backoff-1', { organizationId: testOrg.id }),
          acquireNextRunnableTask('worker-backoff-2', { organizationId: testOrg.id }),
        ]);

        const claimedCount = [claim1, claim2].filter((c) => c?.task.id === task.id).length;
        assert.equal(claimedCount, 1, 'After backoff expires, task must be claimed strictly once');

        const winner = claim1 ?? claim2;
        if (winner) {
          await releaseTaskLock(task.id, winner.task.lockedBy!, winner.lockToken);
        }

        // 2nd failure (retryCount === maxRetries === 1) -> Dead-Letter Queue (BLOCKED)
        await transitionTaskStatus({
          organizationId: testOrg.id,
          taskId: task.id,
          toStatus: 'FAILED',
          reason: 'Simulasi gagal berulang mencapai batas maxRetries',
          actorType: 'system',
          actorName: 'TestRunner',
        });
        const [failedAgain] = await db
          .select()
          .from(autonomousTasks)
          .where(eq(autonomousTasks.id, task.id));
        await handleFailedTask(cmd, failedAgain);

        const [dlqRow] = await db
          .select()
          .from(autonomousTasks)
          .where(eq(autonomousTasks.id, task.id));
        assert.equal(dlqRow.status, 'BLOCKED', 'Exhausted retries must move task to DLQ (BLOCKED)');
        assert.ok(dlqRow.deadLetterReason && dlqRow.deadLetterReason.length > 5, 'deadLetterReason must be populated');

        return `Backoff ${b1}ms->${b2}ms->${b3}ms, klaim dini diblokir, klaim pasca-backoff=1x, gagal ulang -> DLQ BLOCKED`;
      } finally {
        await setTestOrgActive(false, 3);
        await pauseCommand(cmd.id);
      }
    });

    // =========================================================================
    // TEST 7: Dependency ordering & priority queue order
    // =========================================================================
    await runCase('7', 'Tugas dengan dependensi dieksekusi sesuai urutan dependensi & antrean prioritas', async () => {
      const cmd = await createTestCommand('T7-DepsAndPriority');
      try {
        const taskA = await createTestTask(cmd.id, agent1.id, {
          title: 'Task A (Prasyarat - Rendah)',
          priority: 'Rendah',
        });
        const taskB = await createTestTask(cmd.id, agent2.id, {
          title: 'Task B (Tergantung A - Kritis)',
          priority: 'Kritis',
          dependsOnTaskIds: [taskA.id],
        });
        const taskC = await createTestTask(cmd.id, agent3.id, {
          title: 'Task C (Independen - Tinggi)',
          priority: 'Tinggi',
        });

        await setTestOrgActive(true, 3);
        // 1st claim MUST be Task C (Tinggi > Rendah, while Task B is blocked by Task A!)
        const first = await acquireNextRunnableTask('worker-dep-1', { organizationId: testOrg.id });
        assert.ok(first, 'First runnable task must be claimed');
        assert.equal(first.task.id, taskC.id, `Expected Task C first by priority, got ${first.task.code}`);

        // 2nd claim MUST be Task A (Task B still blocked!)
        const second = await acquireNextRunnableTask('worker-dep-2', { organizationId: testOrg.id });
        assert.ok(second, 'Second runnable task must be claimed');
        assert.equal(second.task.id, taskA.id, `Expected Task A second, got ${second.task.code}`);

        // 3rd claim MUST be null because Task B depends on incomplete Task A
        const thirdBlocked = await acquireNextRunnableTask('worker-dep-3', { organizationId: testOrg.id });
        assert.equal(thirdBlocked, null, 'Task B must NOT be claimed while Task A is incomplete');

        // Complete Task A -> release lock -> Task B becomes runnable immediately
        await transitionTaskStatus({
          organizationId: testOrg.id,
          taskId: taskA.id,
          toStatus: 'COMPLETED',
          reason: 'Task A selesai untuk membuka dependensi Task B',
          actorType: 'coordinator',
          actorName: 'AI Chief Coordinator',
          extraFields: {
            verifiedByCoordinator: true,
            lockedBy: null,
            lockToken: null,
            lockedAt: null,
            leaseExpiresAt: null,
          },
        });

        const fourthUnblocked = await acquireNextRunnableTask('worker-dep-4', { organizationId: testOrg.id });
        assert.ok(fourthUnblocked, 'Task B must become claimable once Task A is COMPLETED');
        assert.equal(fourthUnblocked.task.id, taskB.id, `Expected Task B now unblocked, got ${fourthUnblocked.task.code}`);

        await releaseTaskLock(first.task.id, first.task.lockedBy!, first.lockToken);
        await releaseTaskLock(fourthUnblocked.task.id, fourthUnblocked.task.lockedBy!, fourthUnblocked.lockToken);

        return `Urutan eksekusi tepat: Task C (Tinggi) -> Task A (Prasyarat) -> Task B diblokir sampai A COMPLETED -> Task B diklaim`;
      } finally {
        await setTestOrgActive(false, 3);
        await pauseCommand(cmd.id);
      }
    });

    // =========================================================================
    // TEST 8: Kanban (project_tasks) <-> autonomous_tasks consistency
    // =========================================================================
    await runCase('8', 'Status Kanban dan autonomous_tasks konsisten di seluruh lifecycle', async () => {
      const cmd = await createTestCommand('T8-KanbanSync');
      try {
        const task = await createTestTask(cmd.id, agent1.id, {
          title: 'Tugas Uji Sinkronisasi Kanban',
          status: 'PENDING',
          priority: 'Tinggi',
        });

        const expectKanbanStatus = async (expectedStatus: string) => {
          const rows = await db
            .select()
            .from(projectTasks)
            .where(eq(projectTasks.autonomousTaskId, task.id));
          assert.equal(rows.length, 1, `Expected exactly 1 synced Kanban card, got ${rows.length}`);
          assert.equal(
            rows[0].status,
            expectedStatus,
            `Expected Kanban status='${expectedStatus}', got '${rows[0].status}'`,
          );
          assert.equal(rows[0].assignedAgentId, agent1.id, 'Kanban assignedAgentId must match autonomous task');
        };

        await transitionTaskStatus({
          organizationId: testOrg.id,
          taskId: task.id,
          toStatus: 'ASSIGNED',
          reason: 'Ditugaskan ke agen',
          actorType: 'coordinator',
          actorName: 'Coordinator',
        });
        await expectKanbanStatus('Baru');

        await transitionTaskStatus({
          organizationId: testOrg.id,
          taskId: task.id,
          toStatus: 'IN_PROGRESS',
          reason: 'Agen mulai mengeksekusi',
          actorType: 'agent',
          actorName: agent1.name,
        });
        await expectKanbanStatus('Dikerjakan');

        await transitionTaskStatus({
          organizationId: testOrg.id,
          taskId: task.id,
          toStatus: 'REVIEW',
          reason: 'Menunggu verifikasi QA',
          actorType: 'agent',
          actorName: agent1.name,
        });
        await expectKanbanStatus('Ditinjau');

        await transitionTaskStatus({
          organizationId: testOrg.id,
          taskId: task.id,
          toStatus: 'COMPLETED',
          reason: 'Terverifikasi selesai',
          actorType: 'coordinator',
          actorName: 'Coordinator',
          extraFields: { verifiedByCoordinator: true },
        });
        await expectKanbanStatus('Selesai');

        return '1 kartu Kanban terhubung konsisten: ASSIGNED->Baru, IN_PROGRESS->Dikerjakan, REVIEW->Ditinjau, COMPLETED->Selesai';
      } finally {
        await setTestOrgActive(false, 3);
        await pauseCommand(cmd.id);
      }
    });

    // =========================================================================
    // TEST 9: Atomic AI token, duration, USD cost & step budget counters
    // =========================================================================
    await runCase('9', 'Penggunaan token, durasi, biaya AI, dan step budget tercatat akurat & atomik', async () => {
      const cmd = await createTestCommand('T9-AtomicUsage', {
        maxSteps: 5,
        maxBudgetUsd: '1.000000',
      });
      try {
        const freshAgent = await createTestAgent(9, 2);

        // Fire 8 parallel AI usage logs simultaneously
        const N = 8;
        const promptTok = 100;
        const compTok = 50;
        const expectedSingleCost = estimateCostUsd('gemini-4-hydrogen', promptTok, compTok);
        const expectedTotalCost = expectedSingleCost * N;

        await Promise.all(
          Array.from({ length: N }, (_, i) =>
            recordAiUsage({
              organizationId: testOrg.id,
              commandId: cmd.id,
              agentId: freshAgent.id,
              agentName: freshAgent.name,
              model: 'gemini-4-hydrogen',
              operation: `parallel_usage_${i + 1}`,
              promptTokens: promptTok,
              completionTokens: compTok,
              latencyMs: 250,
              status: 'success',
            }),
          ),
        );

        // Fire 8 parallel step reservations against maxSteps=5
        const reservations = await Promise.all(
          Array.from({ length: N }, () => reserveCommandStepAtomic(cmd.id)),
        );
        const allowedSteps = reservations.filter((r) => r.allowed).length;
        const blockedSteps = reservations.filter(
          (r) => !r.allowed && (r.reason ?? '').includes('Batas maksimum langkah'),
        ).length;

        assert.equal(allowedSteps, 5, `Expected exactly 5 step reservations allowed, got ${allowedSteps}`);
        assert.equal(blockedSteps, 3, `Expected exactly 3 rejected by step ceiling, got ${blockedSteps}`);

        const [updatedCmd] = await db
          .select()
          .from(autonomousCommands)
          .where(eq(autonomousCommands.id, cmd.id));
        const [updatedAgent] = await db
          .select()
          .from(agentProfiles)
          .where(eq(agentProfiles.id, freshAgent.id));
        const usageRows = await db
          .select()
          .from(aiUsageLogs)
          .where(eq(aiUsageLogs.commandId, cmd.id));

        assert.equal(usageRows.length, N, `Expected ${N} ai_usage_logs rows`);
        assert.equal(updatedAgent.totalTokensUsed, N * (promptTok + compTok), 'Exact atomic token sum');
        assert.equal(updatedCmd.currentSteps, 5, 'Exact atomic step ceiling');
        assert.ok(
          Math.abs(Number(updatedCmd.spentCostUsd) - expectedTotalCost) < 1e-6,
          `Expected spentCostUsd=${expectedTotalCost.toFixed(6)}, got ${updatedCmd.spentCostUsd}`,
        );

        return `${N} panggilan paralel -> ${updatedAgent.totalTokensUsed} token tepat, biaya=$${Number(updatedCmd.spentCostUsd).toFixed(6)}, step limit 5/8 atomik`;
      } finally {
        await setTestOrgActive(false, 3);
        await pauseCommand(cmd.id);
      }
    });

    // =========================================================================
    // TEST 10: Phase 1 permission & security hardening preserved + Phase 2 operational API
    // =========================================================================
    await runCase('10', 'Permission, keamanan Fase 1 tetap lulus penuh & API operasional Fase 2 terproteksi', async () => {
      const tokenMap = new Map<string, DecodedIdToken>();
      const makeDecoded = (uid: string, email: string, name: string): DecodedIdToken =>
        ({
          uid,
          email,
          email_verified: true,
          name,
          aud: 'test',
          auth_time: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + 3600,
          iat: Math.floor(Date.now() / 1000),
          iss: 'https://securetoken.google.com/test',
          sub: uid,
          firebase: { identities: {}, sign_in_provider: 'google.com' },
        }) as DecodedIdToken;

      const ownerToken = `tok_p2_owner_${runSuffix}`;
      tokenMap.set(
        ownerToken,
        makeDecoded(
          prodOwnerUser?.uid ?? `uid_p2_owner_${runSuffix}`,
          prodOwnerMember.email,
          prodOwnerMember.fullName,
        ),
      );

      // Create non-Owner test employee with dashboard:read + projects:read only (NO audit:read, NOT owner)
      const [empUser] = await db
        .insert(users)
        .values({
          uid: `uid_p2_emp_${runSuffix}`,
          email: `p2_emp_${runSuffix}@test.local`,
          displayName: 'Staf Uji Fase 2',
        })
        .returning();
      prodCleanup.userIds.push(empUser.id);

      const [empMember] = await db
        .insert(memberships)
        .values({
          organizationId: prodOrg.id,
          officeId: prodOffice.id,
          userId: empUser.id,
          jobRoleId: prodStaffRole.id,
          fullName: 'Staf Uji Fase 2',
          email: empUser.email,
          isOwner: false,
          permissionsJson: JSON.stringify(['dashboard:read', 'projects:read', 'office:read']),
          skillsJson: '[]',
          officeZone: 'project_zone',
          currentActivity: 'Pengujian Fase 2',
        })
        .returning();
      prodCleanup.memberIds.push(empMember.id);

      const empToken = `tok_p2_emp_${runSuffix}`;
      tokenMap.set(empToken, makeDecoded(empUser.uid, empUser.email, empUser.displayName));

      (adminAuth as unknown as { verifyIdToken: (t: string) => Promise<DecodedIdToken> }).verifyIdToken =
        async (token: string) => {
          const hit = tokenMap.get(token);
          if (!hit) throw new Error('Invalid test token');
          return hit;
        };

      const app = express();
      app.use(express.json());
      app.use('/api', apiRouter);
      httpServer = http.createServer(app);
      await new Promise<void>((resolve) => httpServer!.listen(0, '127.0.0.1', resolve));
      const addr = httpServer.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const reqApi = async (method: string, path: string, token?: string, body?: unknown) => {
        const headers: Record<string, string> = {};
        if (token) headers['Authorization'] = `Bearer ${token}`;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const res = await fetch(`${baseUrl}${path}`, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        return { status: res.status, data };
      };

      // 1. Unauthenticated -> 401
      const rUnauth = await reqApi('PATCH', '/api/autonomous/control/config', undefined, {
        maxConcurrentTasks: 4,
      });
      assert.equal(rUnauth.status, 401, `Expected 401 unauthenticated, got ${rUnauth.status}`);

      // 2. Non-Owner -> 403 on PATCH /control/config
      const rNonOwner = await reqApi('PATCH', '/api/autonomous/control/config', empToken, {
        maxConcurrentTasks: 5,
      });
      assert.equal(rNonOwner.status, 403, `Expected 403 for non-Owner config change, got ${rNonOwner.status}`);

      // 3. Owner invalid bounds -> 400
      const rInvalid = await reqApi('PATCH', '/api/autonomous/control/config', ownerToken, {
        maxConcurrentTasks: 99,
      });
      assert.equal(rInvalid.status, 400, `Expected 400 for out-of-range concurrency, got ${rInvalid.status}`);

      // 4. Owner valid update -> 200
      const rOwnerCfg = await reqApi('PATCH', '/api/autonomous/control/config', ownerToken, {
        maxConcurrentTasks: 4,
      });
      assert.equal(rOwnerCfg.status, 200, `Expected 200 for Owner config update, got ${rOwnerCfg.status}`);
      assert.equal(rOwnerCfg.data['maxConcurrentTasks'], 4);

      // 5. Owner overview exposes Phase 2 workforceSummary & controlState telemetry
      const rOverview = await reqApi('GET', '/api/autonomous/overview', ownerToken);
      assert.equal(rOverview.status, 200);
      const ctrl = rOverview.data['controlState'] as Record<string, unknown>;
      const wfSummary = rOverview.data['workforceSummary'] as Record<string, unknown>;
      assert.equal(ctrl['maxConcurrentTasks'], 4);
      assert.equal(typeof ctrl['inFlightCount'], 'number');
      assert.ok(wfSummary && typeof wfSummary['waitingTasksCount'] === 'number');

      // 6. Owner dashboard exposes workforceSummary; Non-Owner without audit:read gets zeroed AI cost
      const rOwnerDash = await reqApi('GET', '/api/dashboard', ownerToken);
      assert.equal(rOwnerDash.status, 200);
      assert.ok(rOwnerDash.data['workforceSummary'], 'Owner dashboard must include workforceSummary');

      const rEmpDash = await reqApi('GET', '/api/dashboard', empToken);
      assert.equal(rEmpDash.status, 200);
      const empWf = rEmpDash.data['workforceSummary'] as Record<string, unknown>;
      assert.equal(empWf['totalEstimatedCostUsd'], 0, 'Non-Owner without audit:read must not see AI spend');
      assert.equal(empWf['totalAiTokens'], 0, 'Non-Owner without audit:read must not see AI token totals');

      // 7. GET /api/tasks succeeds & preserves Phase 1 project scoping
      const rTasks = await reqApi('GET', '/api/tasks', ownerToken);
      assert.equal(rTasks.status, 200);
      assert.ok(Array.isArray(rTasks.data['tasks']));

      return 'Unauth=401, non-Owner config=403, invalid=400, Owner config=200, overview & dashboard workforceSummary terverifikasi + AI cost non-Owner terisolasi';
    });
  } finally {
    (adminAuth as unknown as { verifyIdToken: typeof origVerifyIdToken }).verifyIdToken = origVerifyIdToken;
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    }

    // Restore prod organization control state & clean up any test member/audit rows on prodOrg
    if (prodOrigControl) {
      await db
        .update(autonomousControlState)
        .set({
          isPaused: prodOrigControl.isPaused,
          emergencyStopped: prodOrigControl.emergencyStopped,
          emergencyReason: prodOrigControl.emergencyReason,
          maxConcurrentTasks: prodOrigControl.maxConcurrentTasks,
          updatedByName: prodOrigControl.updatedByName,
          updatedAt: prodOrigControl.updatedAt,
        })
        .where(eq(autonomousControlState.id, prodOrigControl.id));
    }
    if (prodCleanup.memberIds.length > 0) {
      await db.delete(memberships).where(inArray(memberships.id, prodCleanup.memberIds));
    }
    if (prodCleanup.userIds.length > 0) {
      await db.delete(users).where(inArray(users.id, prodCleanup.userIds));
    }
    await db
      .delete(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, prodOrg.id),
          eq(auditEvents.action, 'workforce_config_updated'),
          eq(auditEvents.targetLabel, `Org #${prodOrg.id}`),
        ),
      );

    // Tear down isolated testOrg completely in strict FK-safe order
    await db.delete(projectTasks).where(eq(projectTasks.organizationId, testOrg.id));
    await db.delete(supervisionLogs).where(eq(supervisionLogs.organizationId, testOrg.id));
    await db.delete(aiUsageLogs).where(eq(aiUsageLogs.organizationId, testOrg.id));
    await db.delete(taskHandoffs).where(eq(taskHandoffs.organizationId, testOrg.id));
    await db.delete(agentMemories).where(eq(agentMemories.organizationId, testOrg.id));
    await db.delete(messages).where(eq(messages.organizationId, testOrg.id));
    await db.delete(documents).where(eq(documents.organizationId, testOrg.id));
    await db.delete(activityEvents).where(eq(activityEvents.organizationId, testOrg.id));
    await db.delete(auditEvents).where(eq(auditEvents.organizationId, testOrg.id));
    await db.delete(knowledgeEmbeddings).where(eq(knowledgeEmbeddings.organizationId, testOrg.id));
    await db.delete(autonomousTaskTransitions).where(eq(autonomousTaskTransitions.organizationId, testOrg.id));
    await db.delete(autonomousAgentRuns).where(eq(autonomousAgentRuns.organizationId, testOrg.id));
    await db.delete(autonomousTasks).where(eq(autonomousTasks.organizationId, testOrg.id));
    await db.delete(autonomousCommands).where(eq(autonomousCommands.organizationId, testOrg.id));
    await db.delete(autonomousControlState).where(eq(autonomousControlState.organizationId, testOrg.id));
    await db.delete(channels).where(eq(channels.organizationId, testOrg.id));
    await db.delete(projects).where(eq(projects.organizationId, testOrg.id));
    await db.delete(agentProfiles).where(eq(agentProfiles.organizationId, testOrg.id));
    await db.delete(jobRoles).where(eq(jobRoles.organizationId, testOrg.id));
    await db.delete(offices).where(eq(offices.organizationId, testOrg.id));
    await db.delete(organizations).where(eq(organizations.id, testOrg.id));
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;
  console.log(`\n=== PHASE 2 TEST SUMMARY: ${passedCount}/${results.length} PASSED, ${failedCount} FAILED ===`);
  if (failedCount > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal Phase 2 test runner error:', err);
  process.exit(1);
});
