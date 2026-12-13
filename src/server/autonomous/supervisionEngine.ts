import { GoogleGenAI, Type } from '@google/genai';
import crypto from 'crypto';
import { and, asc, eq, isNull, lt, or } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agentProfiles,
  aiUsageLogs,
  autonomousCommands,
  autonomousControlState,
  autonomousTasks,
  projects,
  supervisionLogs,
} from '../../db/schema.ts';
import { broadcastToOrganization } from '../realtime.ts';
import type { SupervisionPhase } from '../../shared/types.ts';
import {
  incrementAgentCompletedCount,
  recordActivity,
  recordAiUsage,
  recordAudit,
} from './auditService.ts';
import {
  executeAutonomousTask,
  setAgentLiveState,
  type ExecuteTaskOptions,
} from './agentRuntime.ts';
import { markHandoffCompletedForTask, postAgentChatMessage } from './collaborationService.ts';
import { indexMemoryEmbedding, proposeAutonomousKnowledgeRecord } from './knowledgeService.ts';
import {
  acquireRunnableTasksBatch,
  computeExponentialBackoffMs,
  DEFAULT_BACKOFF_BASE_MS,
  DEFAULT_LEASE_MS,
  getOrCreateControlState,
  recoverStaleLocks,
  releaseTaskLock,
  STALE_LOCK_MS,
  transitionTaskStatus,
} from './taskQueue.ts';

const SUPERVISOR_MODEL = 'gemini-4-hydrogen';
const WORKER_ID = `supervisor-${process.pid}-${Math.random().toString(36).slice(2, 6)}`;
const TICK_INTERVAL_MS = 4500;

let workerTimer: NodeJS.Timeout | null = null;
let cycleRunning = false;
const inFlightExecutions = new Map<number, Promise<void>>();

export function getWorkforceEngineStats() {
  return {
    workerId: WORKER_ID,
    workerActive: workerTimer !== null,
    inFlightTaskIds: Array.from(inFlightExecutions.keys()),
    inFlightCount: inFlightExecutions.size,
  };
}

export async function waitForInFlightExecutions(): Promise<void> {
  if (inFlightExecutions.size === 0) return;
  await Promise.allSettled(Array.from(inFlightExecutions.values()));
}

function getGenAiClient(): GoogleGenAI | null {
  const apiKey = process.env['GEMINI_API_KEY'] ?? process.env['API_KEY'];
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

async function logSupervision(
  organizationId: number,
  commandId: number | null,
  phase: SupervisionPhase,
  summary: string,
  actionTaken: string,
) {
  await db.insert(supervisionLogs).values({
    organizationId,
    commandId,
    phase,
    summary,
    actionTaken,
  });

  await db
    .update(autonomousControlState)
    .set({ lastSupervisionAt: new Date(), updatedAt: new Date() })
    .where(eq(autonomousControlState.organizationId, organizationId));

  broadcastToOrganization(organizationId, {
    type: 'autonomous:supervision_tick',
    payload: { commandId, phase, summary, actionTaken },
  });
}

export async function verifyTaskInReview(
  command: typeof autonomousCommands.$inferSelect,
  task: typeof autonomousTasks.$inferSelect,
) {
  // Atomic verification lock prevents duplicate QA verification across workers
  const now = new Date();
  const cutoff = new Date(now.getTime() - STALE_LOCK_MS);
  const verifyToken = crypto.randomUUID();
  const [lockedReview] = await db
    .update(autonomousTasks)
    .set({
      lockedBy: WORKER_ID,
      lockToken: verifyToken,
      lockedAt: now,
      leaseExpiresAt: new Date(now.getTime() + DEFAULT_LEASE_MS),
      updatedAt: now,
    })
    .where(
      and(
        eq(autonomousTasks.id, task.id),
        eq(autonomousTasks.status, 'REVIEW'),
        or(isNull(autonomousTasks.leaseExpiresAt), lt(autonomousTasks.leaseExpiresAt, now)),
        or(isNull(autonomousTasks.lockedAt), lt(autonomousTasks.lockedAt, cutoff)),
      ),
    )
    .returning();
  if (!lockedReview) return;

  try {
    const [agent] = task.assignedAgentId
      ? await db.select().from(agentProfiles).where(eq(agentProfiles.id, task.assignedAgentId))
      : [null];

    const ai = getGenAiClient();
    let approved = false;
    let notes = 'Verifikasi QA belum diselesaikan.';
    let revisionDirective = '';

    if (ai) {
      const started = Date.now();
      try {
        const res = await ai.models.generateContent({
          model: SUPERVISOR_MODEL,
          contents: `Anda adalah Chief Coordinator & Autonomous Supervisor Office AI.
Tugas Anda adalah MEMVERIFIKASI secara objektif apakah hasil kerja agen memenuhi acceptance criteria. JANGAN menandai selesai hanya berdasarkan klaim agen — periksa isi deliverable aktual.

PERINTAH OWNER: ${command.objective}
TUGAS [${task.code}]: ${task.title}
ACCEPTANCE CRITERIA: ${task.acceptanceCriteria}
EXPECTED OUTPUT: ${task.expectedOutput}
RETRIES SUDAH DILAKUKAN: ${task.retryCount} / ${task.maxRetries}

DELIVERABLE AKTUAL AGEN (${agent?.name ?? 'Agen'}):
${(task.outputText ?? '(KOSONG)').slice(0, 2800)}

Evaluasi:
1. Apakah deliverable konkret, relevan, dan menjawab kriteria keberhasilan?
2. Apakah ada klaim tindakan terlarang atau konten kosong/generik?
Berikan keputusan JSON.`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                passed: { type: Type.BOOLEAN },
                verificationNotes: { type: Type.STRING },
                revisionDirective: { type: Type.STRING },
              },
              required: ['passed', 'verificationNotes'],
            },
          },
        });

        const usage = res.usageMetadata;
        await recordAiUsage({
          organizationId: task.organizationId,
          commandId: command.id,
          taskId: task.id,
          agentName: 'AI Chief Coordinator',
          model: SUPERVISOR_MODEL,
          operation: 'supervisor_verify_task',
          promptTokens: usage?.promptTokenCount ?? 350,
          completionTokens: usage?.candidatesTokenCount ?? 150,
          latencyMs: Date.now() - started,
          status: 'success',
        });

        const parsed = JSON.parse(res.text ?? '{}') as {
          passed?: boolean;
          verificationNotes?: string;
          revisionDirective?: string;
        };
        approved = Boolean(parsed.passed);
        notes =
          parsed.verificationNotes ??
          (approved
            ? 'Hasil diverifikasi memenuhi acceptance criteria.'
            : 'Hasil belum memenuhi acceptance criteria.');
        revisionDirective = parsed.revisionDirective ?? '';
      } catch (err) {
        // Strict quality rule: NEVER auto-approve when QA verification fails
        const errMsg = err instanceof Error ? err.message : 'error';
        approved = false;
        notes = `Verifikasi QA gagal dijalankan karena gangguan layanan AI (${errMsg}). Tugas tidak di-auto-approve.`;
        revisionDirective =
          'Lakukan pemeriksaan ulang QA setelah layanan verifikasi pulih atau tinjau manual oleh Owner.';
        await recordAiUsage({
          organizationId: task.organizationId,
          commandId: command.id,
          taskId: task.id,
          agentName: 'AI Chief Coordinator',
          model: SUPERVISOR_MODEL,
          operation: 'supervisor_verify_task',
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          status: 'error',
        });
        await recordAudit({
          organizationId: task.organizationId,
          category: 'autonomous_qa',
          action: 'qa_verification_failed_no_auto_approve',
          actorName: 'AI Chief Coordinator',
          actorRole: 'coordinator',
          targetType: 'autonomous_task',
          targetLabel: `${task.code} — ${task.title}`,
          detail: notes,
        });
      }
    } else {
      approved = false;
      notes =
        'Layanan AI verifikasi QA tidak tersedia di server. Tugas ditahan (tidak di-auto-approve).';
      revisionDirective = 'Aktifkan GEMINI_API_KEY atau lakukan verifikasi manual oleh Owner.';
    }

    if (approved) {
      await transitionTaskStatus({
        organizationId: task.organizationId,
        taskId: task.id,
        toStatus: 'COMPLETED',
        reason: `Terverifikasi oleh AI Chief Coordinator: ${notes}`,
        actorType: 'coordinator',
        actorName: 'AI Chief Coordinator',
        extraFields: {
          verifiedByCoordinator: true,
          verificationNotes: notes,
          deadLetterReason: null,
          nextRetryAt: null,
          completedAt: new Date(),
          lockedBy: null,
          lockToken: null,
          lockedAt: null,
          leaseExpiresAt: null,
        },
        expectedLockToken: verifyToken,
      });

      if (agent) {
        await incrementAgentCompletedCount(agent.id);
        await setAgentLiveState(
          task.organizationId,
          agent.id,
          'Completed',
          `Selesai & terverifikasi [${task.code}]`,
          task.code,
        );
      }

      await markHandoffCompletedForTask(
        task.organizationId,
        task.id,
        `Tugas delegasi [${task.code}] terverifikasi selesai oleh Chief Coordinator.`,
      );

      await indexMemoryEmbedding({
        organizationId: task.organizationId,
        entityType: 'task_execution',
        entityId: task.id,
        code: task.code,
        title: `${task.title} (${agent?.name ?? 'Agen'})`,
        contentText: `Kriteria: ${task.acceptanceCriteria}\nVerifikasi: ${notes}\nHasil:\n${(task.outputText ?? '').slice(0, 1800)}`,
        accessScope: 'office_pusat',
        verificationStatus: 'verified',
        sourceRef: `Eksekusi ${command.code}/${task.code}`,
        ownerName: agent?.name ?? 'AI Chief Coordinator',
      });

      await logSupervision(
        task.organizationId,
        command.id,
        'VERIFY',
        `[${task.code}] lulus verifikasi acceptance criteria.`,
        `Ditandai COMPLETED oleh AI Chief Coordinator.`,
      );
    } else if (task.retryCount < task.maxRetries) {
      const nextRetryNum = task.retryCount + 1;
      const backoffMs = computeExponentialBackoffMs(nextRetryNum, DEFAULT_BACKOFF_BASE_MS);
      const nextRetryAt = new Date(Date.now() + backoffMs);

      await transitionTaskStatus({
        organizationId: task.organizationId,
        taskId: task.id,
        toStatus: 'ASSIGNED',
        reason: `Revisi diminta (${nextRetryNum}/${task.maxRetries}, backoff ${backoffMs}ms): ${revisionDirective || notes}`,
        actorType: 'coordinator',
        actorName: 'AI Chief Coordinator',
        extraFields: {
          retryCount: nextRetryNum,
          nextRetryAt,
          verificationNotes: revisionDirective || notes,
          verifiedByCoordinator: false,
          lockedBy: null,
          lockToken: null,
          lockedAt: null,
          leaseExpiresAt: null,
        },
        expectedLockToken: verifyToken,
      });

      if (agent) {
        await setAgentLiveState(
          task.organizationId,
          agent.id,
          'Working',
          `Menyiapkan revisi [${task.code}] sesuai arahan Coordinator`,
          task.code,
        );
      }

      if (task.channelId) {
        await postAgentChatMessage({
          organizationId: task.organizationId,
          channelId: task.channelId,
          projectId: task.projectId,
          autonomousTaskId: task.id,
          senderName: 'AI Chief Coordinator',
          senderRoleLabel: 'Autonomous Supervisor',
          messageType: 'notification',
          content: `🔁 **Instruksi Revisi untuk @${agent?.name ?? 'Agen'}** [${task.code}] (Percobaan ${nextRetryNum}/${task.maxRetries}, jeda ${Math.round(backoffMs / 1000)}d):\n${revisionDirective || notes}`,
        });
      }

      await logSupervision(
        task.organizationId,
        command.id,
        'DECIDE',
        `[${task.code}] belum memenuhi kriteria keberhasilan.`,
        `Dikembalikan ke ${agent?.name ?? 'Agen'} untuk revisi ke-${nextRetryNum} (backoff ${backoffMs}ms).`,
      );
    } else {
      const dlqReason = `Dead-Letter Queue: gagal memenuhi acceptance criteria setelah ${task.maxRetries} revisi. Catatan: ${notes}`;
      await transitionTaskStatus({
        organizationId: task.organizationId,
        taskId: task.id,
        toStatus: 'BLOCKED',
        reason: `Eskalasi ke Owner: ${dlqReason}`,
        actorType: 'coordinator',
        actorName: 'AI Chief Coordinator',
        extraFields: {
          verificationNotes: notes,
          lastError: dlqReason,
          deadLetterReason: dlqReason,
          nextRetryAt: null,
          lockedBy: null,
          lockToken: null,
          lockedAt: null,
          leaseExpiresAt: null,
        },
        expectedLockToken: verifyToken,
      });

      if (agent) {
        await setAgentLiveState(
          task.organizationId,
          agent.id,
          'Blocked',
          `Terblokir / Eskalasi Owner [${task.code}]`,
          task.code,
        );
      }

      if (task.channelId) {
        await postAgentChatMessage({
          organizationId: task.organizationId,
          channelId: task.channelId,
          projectId: task.projectId,
          autonomousTaskId: task.id,
          senderName: 'AI Chief Coordinator',
          senderRoleLabel: 'Autonomous Supervisor',
          messageType: 'system',
          content: `⚠️ **Eskalasi Owner (Dead-Letter)** — [${task.code}] *${task.title}* terblokir setelah ${task.maxRetries} revisi. Mohon tinjau atau tugaskan ulang agen di Command Center.`,
        });
      }

      await logSupervision(
        task.organizationId,
        command.id,
        'ANALYZE',
        `[${task.code}] gagal memenuhi kriteria setelah ${task.maxRetries} revisi.`,
        `Masuk Dead-Letter Queue & dieskalasikan ke Owner (BLOCKED).`,
      );
    }
  } finally {
    await releaseTaskLock(task.id, WORKER_ID, verifyToken);
  }
}

export async function handleFailedTask(
  command: typeof autonomousCommands.$inferSelect,
  task: typeof autonomousTasks.$inferSelect,
  options?: { backoffBaseMs?: number },
) {
  if (task.retryCount < task.maxRetries) {
    const nextRetryNum = task.retryCount + 1;
    const backoffMs = computeExponentialBackoffMs(
      nextRetryNum,
      options?.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS,
    );
    const nextRetryAt = new Date(Date.now() + backoffMs);

    // Atomic guard ensures FAILED -> ASSIGNED retry scheduling happens at most once per failure
    const [updated] = await db
      .update(autonomousTasks)
      .set({
        status: 'ASSIGNED',
        retryCount: nextRetryNum,
        nextRetryAt,
        lockedBy: null,
        lockToken: null,
        lockedAt: null,
        leaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(autonomousTasks.id, task.id),
          eq(autonomousTasks.status, 'FAILED'),
          eq(autonomousTasks.retryCount, task.retryCount),
        ),
      )
      .returning();

    if (!updated) return;

    await recordAudit({
      organizationId: task.organizationId,
      category: 'autonomous_retry',
      action: 'task_retry_scheduled_backoff',
      actorName: 'AI Chief Coordinator',
      actorRole: 'coordinator',
      targetType: 'autonomous_task',
      targetLabel: `${task.code} — ${task.title}`,
      detail: `Retry ${nextRetryNum}/${task.maxRetries} dijadwalkan dengan exponential backoff ${backoffMs}ms (nextRetryAt=${nextRetryAt.toISOString()}).`,
    });

    await logSupervision(
      task.organizationId,
      command.id,
      'ANALYZE',
      `Mendeteksi kegagalan pada [${task.code}]: ${(task.lastError ?? '').slice(0, 120)}`,
      `Menjadwalkan retry ke-${nextRetryNum}/${task.maxRetries} dengan exponential backoff ${backoffMs}ms.`,
    );

    broadcastToOrganization(task.organizationId, {
      type: 'autonomous:task_updated',
      payload: {
        taskId: updated.id,
        commandId: updated.commandId,
        code: updated.code,
        fromStatus: 'FAILED',
        toStatus: 'ASSIGNED',
        nextRetryAt: nextRetryAt.toISOString(),
        backoffMs,
      },
    });
  } else {
    const dlqReason = `Dead-Letter Queue: batas retry (${task.maxRetries}) tercapai. Error terakhir: ${task.lastError ?? 'tidak diketahui'}`;
    await transitionTaskStatus({
      organizationId: task.organizationId,
      taskId: task.id,
      toStatus: 'BLOCKED',
      reason: `Dieskalasikan ke Owner — ${dlqReason}`,
      actorType: 'coordinator',
      actorName: 'AI Chief Coordinator',
      extraFields: {
        deadLetterReason: dlqReason,
        nextRetryAt: null,
        lockedBy: null,
        lockToken: null,
        lockedAt: null,
        leaseExpiresAt: null,
      },
    });

    if (task.assignedAgentId) {
      await setAgentLiveState(
        task.organizationId,
        task.assignedAgentId,
        'Blocked',
        `Dead-Letter / Eskalasi Owner [${task.code}]`,
        task.code,
      );
    }

    if (task.channelId) {
      await postAgentChatMessage({
        organizationId: task.organizationId,
        channelId: task.channelId,
        projectId: task.projectId,
        autonomousTaskId: task.id,
        senderName: 'AI Chief Coordinator',
        senderRoleLabel: 'Autonomous Supervisor',
        messageType: 'system',
        content: `🚨 **Eskalasi Kegagalan (Dead-Letter)** — [${task.code}] *${task.title}* gagal setelah ${task.maxRetries} percobaan (${task.lastError ?? 'Error tidak diketahui'}). Menunggu arahan Owner.`,
      });
    }

    await logSupervision(
      task.organizationId,
      command.id,
      'DECIDE',
      `[${task.code}] gagal permanen setelah ${task.maxRetries} retry.`,
      `Masuk Dead-Letter Queue (BLOCKED) dan dilaporkan ke Owner.`,
    );
  }
}

async function finalizeCompletedCommand(
  command: typeof autonomousCommands.$inferSelect,
  allTasks: Array<typeof autonomousTasks.$inferSelect>,
) {
  const completedTasks = allTasks.filter((t) => t.status === 'COMPLETED');
  const unfinishedTasks = allTasks.filter((t) => t.status !== 'COMPLETED');

  const agentRows = await db
    .select()
    .from(agentProfiles)
    .where(eq(agentProfiles.organizationId, command.organizationId));
  const agentMap = new Map(agentRows.map((a) => [a.id, a]));

  const usageRows = await db
    .select()
    .from(aiUsageLogs)
    .where(eq(aiUsageLogs.commandId, command.id));
  const totalTokens = usageRows.reduce((s, r) => s + r.totalTokens, 0);
  const totalCostUsd = usageRows.reduce((s, r) => s + (Number(r.estimatedCostUsd) || 0), 0);

  const involvedAgents = Array.from(
    new Set(
      completedTasks
        .map((t) => (t.assignedAgentId ? agentMap.get(t.assignedAgentId)?.name : null))
        .filter((n): n is string => Boolean(n)),
    ),
  );

  const artifactLines: string[] = [];
  for (const t of completedTasks) {
    try {
      const arts = JSON.parse(t.outputArtifactsJson) as Array<{ title?: string }>;
      if (Array.isArray(arts)) {
        for (const a of arts) {
          if (a.title) artifactLines.push(`- [${t.code}] ${a.title}`);
        }
      }
    } catch {
      // ignore malformed json
    }
  }

  let executiveSummary = `Seluruh ${completedTasks.length} tugas aktif telah terverifikasi selesai oleh AI Chief Coordinator.`;
  let lessonSummary = `Pelaksanaan otonom ${command.code} menyelesaikan ${completedTasks.length} tugas terkoordinasi lintas agen.`;

  const ai = getGenAiClient();
  if (ai) {
    const started = Date.now();
    try {
      const res = await ai.models.generateContent({
        model: SUPERVISOR_MODEL,
        contents: `Anda adalah AI Chief Coordinator. Susun ringkasan hasil akhir eksekutif (1-2 paragraf padat) dan 1 pelajaran organisasi (lesson learned) berdasarkan bukti tugas yang TELAH TERVERIFIKASI.

TUJUAN OWNER [${command.code}]: ${command.objective}
PERINTAH ASLI: ${command.commandText}

HASIL TUGAS TERVERIFIKASI:
${completedTasks.map((t) => `### [${t.code}] ${t.title}\nVerifikasi: ${t.verificationNotes ?? 'Lulus'}\nOutput:\n${(t.outputText ?? '').slice(0, 650)}`).join('\n\n')}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              executiveSummary: { type: Type.STRING },
              lessonTitle: { type: Type.STRING },
              lessonSummary: { type: Type.STRING },
              lessonSteps: { type: Type.STRING },
              lessonResult: { type: Type.STRING },
            },
            required: ['executiveSummary', 'lessonTitle', 'lessonSummary'],
          },
        },
      });

      const usage = res.usageMetadata;
      await recordAiUsage({
        organizationId: command.organizationId,
        commandId: command.id,
        agentName: 'AI Chief Coordinator',
        model: SUPERVISOR_MODEL,
        operation: 'supervisor_completion_report',
        promptTokens: usage?.promptTokenCount ?? 500,
        completionTokens: usage?.candidatesTokenCount ?? 300,
        latencyMs: Date.now() - started,
        status: 'success',
      });

      const parsed = JSON.parse(res.text ?? '{}') as {
        executiveSummary?: string;
        lessonTitle?: string;
        lessonSummary?: string;
        lessonSteps?: string;
        lessonResult?: string;
      };

      if (parsed.executiveSummary) executiveSummary = parsed.executiveSummary;
      if (parsed.lessonSummary) lessonSummary = parsed.lessonSummary;

      await proposeAutonomousKnowledgeRecord({
        organizationId: command.organizationId,
        projectId: command.projectId,
        ownerMemberId: command.createdByMemberId,
        ownerName: command.createdByName,
        nodeType: 'learning',
        title: parsed.lessonTitle ?? `Pembelajaran Proyek ${command.code}`,
        summary: lessonSummary,
        stepsText:
          parsed.lessonSteps ?? completedTasks.map((t) => `${t.code}: ${t.title}`).join('; '),
        resultText:
          parsed.lessonResult ?? 'Seluruh acceptance criteria proyek terpenuhi dan diverifikasi.',
        sourceType: 'autonomous_command',
        sourceRefId: command.id,
        sourceTitle: `Laporan ${command.code}`,
        sourceDetail: `Diusulkan otomatis oleh AI Chief Coordinator setelah verifikasi ${completedTasks.length} tugas.`,
        accessScope: 'office_pusat',
      });
    } catch (err) {
      console.warn('[SupervisionEngine] Completion report fallback:', err);
    }
  }

  const reportText = [
    `## Laporan Penyelesaian Resmi — ${command.code}`,
    '',
    `### 1. Tujuan Owner`,
    command.objective,
    '',
    `### 2. Hasil Akhir`,
    executiveSummary,
    '',
    `### 3. Daftar Pekerjaan Selesai (${completedTasks.length})`,
    ...completedTasks.map((t) => `- **${t.code} — ${t.title}** (Level ${t.autonomyLevel})`),
    '',
    `### 4. Agen yang Terlibat`,
    involvedAgents.length > 0 ? involvedAgents.map((n) => `- ${n}`).join('\n') : '- AI Chief Coordinator',
    '',
    `### 5. Dokumen & Hasil Pekerjaan`,
    artifactLines.length > 0 ? artifactLines.join('\n') : '- Tersimpan pada output tugas terkait.',
    '',
    `### 6. Bukti Verifikasi Chief Coordinator`,
    ...completedTasks.map(
      (t) => `- **${t.code}**: ${t.verificationNotes ?? 'Terverifikasi memenuhi acceptance criteria.'}`,
    ),
    '',
    `### 7. Pekerjaan Belum Selesai / Dibatalkan`,
    unfinishedTasks.length > 0
      ? unfinishedTasks.map((t) => `- **${t.code} — ${t.title}** (${t.status})`).join('\n')
      : '- Tidak ada (100% pekerjaan aktif telah selesai diverifikasi).',
    '',
    `### 8. Penggunaan & Biaya AI Proyek`,
    `- Total Token: ${totalTokens.toLocaleString('id-ID')} token (${usageRows.length} eksekusi model)`,
    `- Estimasi Biaya AI: $${totalCostUsd.toFixed(6)} USD (Batas anggaran: $${Number(command.maxBudgetUsd).toFixed(4)} USD)`,
  ].join('\n');

  await db
    .update(autonomousCommands)
    .set({
      status: 'COMPLETED',
      completionReport: reportText,
      spentCostUsd: totalCostUsd.toFixed(6),
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(autonomousCommands.id, command.id));

  for (const t of completedTasks) {
    if (t.assignedAgentId) {
      await setAgentLiveState(
        command.organizationId,
        t.assignedAgentId,
        'Idle',
        `Siaga — menyelesaikan proyek ${command.code}`,
        null,
      );
    }
  }

  if (command.projectId) {
    await db
      .update(projects)
      .set({
        status: 'Ditinjau',
        outcomeSummary: executiveSummary.slice(0, 480),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, command.projectId));

    broadcastToOrganization(command.organizationId, {
      type: 'project:updated',
      payload: { projectId: command.projectId, status: 'Ditinjau' },
    });
  }

  if (command.channelId) {
    await postAgentChatMessage({
      organizationId: command.organizationId,
      channelId: command.channelId,
      projectId: command.projectId,
      senderName: 'AI Chief Coordinator',
      senderRoleLabel: 'Autonomous Supervisor',
      messageType: 'system',
      content: `🏁 **Laporan Penyelesaian [${command.code}] untuk Owner**\n\n${reportText}`,
    });
  }

  await indexMemoryEmbedding({
    organizationId: command.organizationId,
    entityType: 'project_history',
    entityId: command.id,
    code: command.code,
    title: `Laporan Selesai: ${command.objective.slice(0, 100)}`,
    contentText: reportText,
    accessScope: 'office_pusat',
    verificationStatus: 'verified',
    sourceRef: `Completion Report ${command.code}`,
    ownerName: command.createdByName,
  });

  await recordActivity({
    organizationId: command.organizationId,
    projectId: command.projectId,
    eventType: 'autonomous_command_completed',
    title: `Perintah Otonom ${command.code} Selesai Diverifikasi`,
    summary: lessonSummary.slice(0, 200),
    actorName: 'AI Chief Coordinator',
    sourceType: 'autonomous_command',
    sourceId: command.id,
    sourceLabel: command.code,
  });

  await recordAudit({
    organizationId: command.organizationId,
    category: 'autonomous_command',
    action: 'command_completed',
    actorName: 'AI Chief Coordinator',
    actorRole: 'coordinator',
    targetType: 'autonomous_command',
    targetLabel: command.code,
    detail: `Seluruh ${completedTasks.length} tugas terverifikasi COMPLETED (biaya $${totalCostUsd.toFixed(6)}) dan laporan resmi dikirim kepada Owner.`,
  });

  await logSupervision(
    command.organizationId,
    command.id,
    'REPORT',
    `Seluruh ${completedTasks.length} tugas pada ${command.code} terverifikasi selesai.`,
    `Laporan eksekutif lengkap & biaya AI dikirim ke Owner; draf pembelajaran diajukan ke Neural Network.`,
  );

  broadcastToOrganization(command.organizationId, {
    type: 'autonomous:command_updated',
    payload: { commandId: command.id, code: command.code, status: 'COMPLETED' },
  });
}

/**
 * Dispatches up to `maxConcurrentTasks` distinct runnable tasks concurrently across agents
 * without blocking the supervision loop.
 */
export async function dispatchParallelRunnableTasks(options?: {
  workerId?: string;
  organizationId?: number;
  maxBatch?: number;
  executeOptions?: ExecuteTaskOptions;
}): Promise<number[]> {
  const effectiveWorkerId = options?.workerId ?? WORKER_ID;
  const maxBatch = Math.max(1, options?.maxBatch ?? 6);
  const excludeIds = Array.from(inFlightExecutions.keys());

  const claimedJobs = await acquireRunnableTasksBatch(effectiveWorkerId, maxBatch, {
    organizationId: options?.organizationId,
    excludeTaskIds: excludeIds,
    leaseMs: options?.executeOptions?.leaseMs,
  });

  const dispatchedTaskIds: number[] = [];
  const logPromises: Promise<void>[] = [];

  for (const job of claimedJobs) {
    if (inFlightExecutions.has(job.task.id)) continue;

    dispatchedTaskIds.push(job.task.id);

    const execPromise = executeAutonomousTask(
      job.command,
      job.task,
      job.allCommandTasks,
      options?.executeOptions,
    )
      .catch((err) => {
        console.error(`[SupervisionEngine] Unhandled execution error on ${job.task.code}:`, err);
      })
      .finally(() => {
        inFlightExecutions.delete(job.task.id);
        if (workerTimer) {
          triggerSupervisionSoon();
        }
      });

    inFlightExecutions.set(job.task.id, execPromise);

    logPromises.push(
      logSupervision(
        job.command.organizationId,
        job.command.id,
        'DELEGATE',
        `Mengaktifkan eksekusi paralel [${job.task.code}] ${job.task.title} (Prioritas ${job.task.priority}, Level ${job.task.autonomyLevel}).`,
        `Lock diperoleh oleh ${effectiveWorkerId} (attempt #${job.task.executionAttempt}) dan dikirim ke Agent Runtime.`,
      ).catch((err) => {
        console.error(`[SupervisionEngine] logSupervision error for ${job.task.code}:`, err);
      }),
    );
  }

  if (logPromises.length > 0) {
    await Promise.allSettled(logPromises);
  }

  return dispatchedTaskIds;
}

let scopedOrganizationId: number | undefined;

export async function runSupervisionCycle(targetOrganizationId?: number): Promise<void> {
  if (cycleRunning) return;
  cycleRunning = true;

  const effectiveOrgId = targetOrganizationId ?? scopedOrganizationId;

  try {
    // 1. MONITOR: Recover tasks left mid-flight after restart, crash, or lease expiration
    await recoverStaleLocks(WORKER_ID, { organizationId: effectiveOrgId });

    // 2. Inspect active commands for VERIFY, FAILED backoff/DLQ, and REPORT completion
    const activeCmdWhere =
      effectiveOrgId !== undefined
        ? and(
            eq(autonomousCommands.status, 'RUNNING'),
            eq(autonomousCommands.organizationId, effectiveOrgId),
          )
        : eq(autonomousCommands.status, 'RUNNING');

    const activeCommands = await db
      .select()
      .from(autonomousCommands)
      .where(activeCmdWhere)
      .orderBy(asc(autonomousCommands.createdAt));

    const maxOrgSlotsByOrg = new Map<number, number>();

    for (const cmd of activeCommands) {
      const control = await getOrCreateControlState(cmd.organizationId);
      if (control.isPaused || control.emergencyStopped) continue;
      maxOrgSlotsByOrg.set(cmd.organizationId, Math.max(1, control.maxConcurrentTasks));

      const tasks = await db
        .select()
        .from(autonomousTasks)
        .where(eq(autonomousTasks.commandId, cmd.id))
        .orderBy(asc(autonomousTasks.id));

      if (tasks.length === 0) continue;

      // 2a. ANALYZE & DECIDE on FAILED tasks (exponential backoff retry or Dead-Letter Queue)
      const failedTasks = tasks.filter((t) => t.status === 'FAILED');
      for (const ft of failedTasks) {
        await handleFailedTask(cmd, ft);
      }

      // 2b. VERIFY tasks currently awaiting QA review (non-blocking relative to other agents)
      const reviewTasks = tasks.filter((t) => t.status === 'REVIEW' && !inFlightExecutions.has(t.id));
      for (const rt of reviewTasks) {
        await verifyTaskInReview(cmd, rt);
      }

      // 2c. REPORT only when every non-cancelled task is COMPLETED & verified by Coordinator
      const refreshedTasks =
        failedTasks.length > 0 || reviewTasks.length > 0
          ? await db
              .select()
              .from(autonomousTasks)
              .where(eq(autonomousTasks.commandId, cmd.id))
              .orderBy(asc(autonomousTasks.id))
          : tasks;

      const activeTasks = refreshedTasks.filter((t) => t.status !== 'CANCELLED');
      if (
        activeTasks.length > 0 &&
        activeTasks.every((t) => t.status === 'COMPLETED' && t.verifiedByCoordinator)
      ) {
        await finalizeCompletedCommand(cmd, refreshedTasks);
      }
    }

    // 3. PARALLEL DELEGATE / EXECUTE: Fill available concurrency slots across organizations
    for (const [orgId, maxSlots] of maxOrgSlotsByOrg.entries()) {
      const available = Math.max(0, maxSlots - inFlightExecutions.size);
      if (available > 0) {
        await dispatchParallelRunnableTasks({
          workerId: WORKER_ID,
          organizationId: orgId,
          maxBatch: available,
        });
      }
    }
  } catch (err) {
    console.error('[SupervisionEngine] Cycle error:', err);
  } finally {
    cycleRunning = false;
  }
}

export function startSupervisionWorker(targetOrganizationId?: number) {
  if (workerTimer) return;
  scopedOrganizationId = targetOrganizationId;
  console.log(
    `[SupervisionEngine] Persistent parallel worker started (${WORKER_ID}, interval ${TICK_INTERVAL_MS}ms${targetOrganizationId !== undefined ? `, orgId=${targetOrganizationId}` : ''})`,
  );
  setTimeout(() => {
    void (async () => {
      const startupRecovered = await recoverStaleLocks(WORKER_ID, {
        recoverOtherWorkers: true,
        organizationId: scopedOrganizationId,
      });
      if (startupRecovered > 0) {
        console.log(
          `[SupervisionEngine] Startup recovery restored ${startupRecovered} interrupted task(s) to ASSIGNED.`,
        );
      }
      await runSupervisionCycle(scopedOrganizationId);
    })();
  }, 2500);

  workerTimer = setInterval(() => {
    void runSupervisionCycle(scopedOrganizationId);
  }, TICK_INTERVAL_MS);
}

export function stopSupervisionWorker() {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}

export function isSupervisionWorkerActive(): boolean {
  return workerTimer !== null;
}

export function triggerSupervisionSoon() {
  setTimeout(() => {
    void runSupervisionCycle(scopedOrganizationId);
  }, 250);
}
