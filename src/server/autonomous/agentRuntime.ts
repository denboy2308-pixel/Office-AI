import { GoogleGenAI, Type } from '@google/genai';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agentApprovals,
  agentMemories,
  agentProfiles,
  autonomousAgentRuns,
  autonomousCommands,
  autonomousTasks,
  documents,
  taskHandoffs,
} from '../../db/schema.ts';
import { safeJsonArray } from '../../middleware/auth.ts';
import type { LiveAgentState } from '../../shared/types.ts';
import { broadcastToOrganization } from '../realtime.ts';
import {
  estimateCostUsd,
  incrementAgentFailedCount,
  recordActivity,
  recordAiUsage,
  reserveCommandStepAtomic,
} from './auditService.ts';
import {
  broadcastAgentTyping,
  createStructuredHandoff,
  extractChainFromHandoffs,
  postAgentChatMessage,
} from './collaborationService.ts';
import { indexMemoryEmbedding, searchMemoryContextForAgent } from './knowledgeService.ts';
import {
  DEFAULT_LEASE_MS,
  getOrCreateControlState,
  parseNumberArray,
  releaseTaskLock,
  renewTaskLock,
  transitionTaskStatus,
} from './taskQueue.ts';

const EXECUTION_MODEL = 'gemini-4-hydrogen';

export class TaskTimeoutError extends Error {
  constructor(timeoutMs: number, taskCode: string) {
    super(`Timeout eksekusi terlampaui (${timeoutMs}ms) pada tugas [${taskCode}].`);
    this.name = 'TaskTimeoutError';
  }
}

export class LockLostError extends Error {
  constructor(taskCode: string) {
    super(`Lock/lease eksekusi untuk tugas [${taskCode}] telah kedaluwarsa atau diambil alih worker lain.`);
    this.name = 'LockLostError';
  }
}

export interface AgentWorkOutput {
  workPlan: string;
  deliverable: string;
  chatUpdate: string;
  artifactTitle: string;
  artifactSummary: string;
  memoryNote: string;
  usedTools: string[];
  needsHandoff: boolean;
  handoffTargetAgentId?: number;
  handoffObjective?: string;
  handoffInstructions?: string;
  handoffExpectedOutput?: string;
  promptTokens?: number;
  completionTokens?: number;
  model?: string;
}

export type TaskExecutionHandler = (ctx: {
  command: typeof autonomousCommands.$inferSelect;
  task: typeof autonomousTasks.$inferSelect;
  agent: typeof agentProfiles.$inferSelect;
  signal: AbortSignal;
}) => Promise<AgentWorkOutput>;

export interface ExecuteTaskOptions {
  executor?: TaskExecutionHandler;
  leaseMs?: number;
  heartbeatIntervalMs?: number;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error('Execution aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new Error('Execution aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

const LEVEL_3_PATTERNS: Array<{ actionType: string; pattern: RegExp }> = [
  {
    actionType: 'Level 3 — Tindakan Finansial / Pembayaran',
    pattern: /\b(transfer|bayar|pencairan|pembayaran|invoice|anggaran besar|transaksi dana|pengeluaran dana|disburse|refund|kontrak hukum|legal)\b/i,
  },
  {
    actionType: 'Level 3 — Penghapusan Permanen Data',
    pattern: /\b(hapus permanen|hapus data|delete database|purge|musnahkan|remove records|drop table|hapus akun)\b/i,
  },
  {
    actionType: 'Level 3 — Perubahan Hak Akses / Izin',
    pattern: /\b(ubah izin|grant admin|elevate permission|ubah hak akses|revoke access|promosi owner)\b/i,
  },
  {
    actionType: 'Level 3 — Publikasi Eksternal',
    pattern: /\b(publikasi eksternal|press release publik|posting publik|blast email eksternal|kirim ke publik|launch publik|rilis publik)\b/i,
  },
];

const LEVEL_2_PATTERN =
  /\b(kode|coding|implementasi|sandbox|testing|pengujian|dokumen|blueprint|spesifikasi|perbaikan|patch|audit teknis|desain ux|wireframe)\b/i;

function getGenAiClient(): GoogleGenAI | null {
  const apiKey = process.env['GEMINI_API_KEY'] ?? process.env['API_KEY'];
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function detectSensitiveAction(text: string): string | null {
  for (const rule of LEVEL_3_PATTERNS) {
    if (rule.pattern.test(text)) {
      return rule.actionType;
    }
  }
  return null;
}

export function classifyAutonomyLevel(text: string): {
  level: 1 | 2 | 3;
  reason: string;
} {
  const level3Reason = detectSensitiveAction(text);
  if (level3Reason) {
    return { level: 3, reason: level3Reason };
  }
  if (LEVEL_2_PATTERN.test(text)) {
    return {
      level: 2,
      reason: 'Level 2 — Dokumen kerja, kode sandbox, atau pengujian otomatis dalam lingkup izin.',
    };
  }
  return {
    level: 1,
    reason: 'Level 1 — Riset, analisis, perencanaan, penyusunan laporan, atau pembuatan draf.',
  };
}

export async function setAgentLiveState(
  organizationId: number,
  agentId: number,
  liveState: LiveAgentState,
  currentActivity: string,
  taskCode?: string | null,
) {
  await db
    .update(agentProfiles)
    .set({
      liveState,
      currentActivity,
      isOnline: true,
      lastHeartbeatAt: new Date(),
    })
    .where(eq(agentProfiles.id, agentId));

  broadcastToOrganization(organizationId, {
    type: 'agent:updated',
    payload: {
      agentId,
      liveState,
      currentActivity,
      activeTaskCode: taskCode ?? null,
    },
  });
}

async function saveTaskCheckpoint(
  taskId: number,
  stage: string,
  meta: Record<string, unknown> = {},
  expectedLockToken?: string | null,
) {
  const conditions = [eq(autonomousTasks.id, taskId)];
  if (expectedLockToken) {
    conditions.push(eq(autonomousTasks.lockToken, expectedLockToken));
  }
  await db
    .update(autonomousTasks)
    .set({
      checkpointJson: JSON.stringify({
        stage,
        ...meta,
        updatedAt: new Date().toISOString(),
      }),
      updatedAt: new Date(),
    })
    .where(and(...conditions));
}

function inferActiveLiveState(agentDepartment: string, taskTitle: string): LiveAgentState {
  const text = `${agentDepartment} ${taskTitle}`.toLowerCase();
  if (/riset|research|pasar|kompetitor|analisis/.test(text)) return 'Researching';
  if (/rencana|plan|strategi|roadmap/.test(text)) return 'Planning';
  return 'Working';
}

export async function executeAutonomousTask(
  command: typeof autonomousCommands.$inferSelect,
  task: typeof autonomousTasks.$inferSelect,
  allCommandTasks: Array<typeof autonomousTasks.$inferSelect>,
  options?: ExecuteTaskOptions,
): Promise<void> {
  const startedAt = Date.now();
  let runId: number | null = null;
  const lockOwner = task.lockedBy ?? undefined;
  const lockToken = task.lockToken ?? undefined;
  const effectiveTimeoutMs = Math.max(250, task.timeoutMs || 90_000);
  const leaseMs = options?.leaseMs ?? Math.max(1_500, Math.min(DEFAULT_LEASE_MS, effectiveTimeoutMs));
  const heartbeatMs =
    options?.heartbeatIntervalMs ?? Math.max(400, Math.min(20_000, Math.floor(leaseMs / 3)));

  const controller = new AbortController();
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let timeoutTimer: NodeJS.Timeout | null = null;

  // Renew distributed lock lease periodically and abort immediately if lock was stolen/expired
  if (lockOwner) {
    heartbeatTimer = setInterval(() => {
      void (async () => {
        const renewed = await renewTaskLock(task.id, lockOwner, lockToken, leaseMs);
        if (!renewed && !controller.signal.aborted) {
          controller.abort(new LockLostError(task.code));
        }
      })();
    }, heartbeatMs);
  }

  try {
    if (!task.assignedAgentId) {
      await transitionTaskStatus({
        organizationId: task.organizationId,
        taskId: task.id,
        toStatus: 'BLOCKED',
        reason: 'Tidak ada agen AI yang ditugaskan pada tugas ini.',
        actorType: 'system',
        actorName: 'Agent Runtime',
        extraFields: {
          lastError: 'Missing assignedAgentId',
          lockedBy: null,
          lockToken: null,
          lockedAt: null,
          leaseExpiresAt: null,
        },
        expectedLockToken: lockToken,
      });
      return;
    }

    const [agent] = await db
      .select()
      .from(agentProfiles)
      .where(
        and(
          eq(agentProfiles.id, task.assignedAgentId),
          eq(agentProfiles.organizationId, task.organizationId),
        ),
      );

    if (!agent || agent.status !== 'Aktif') {
      await transitionTaskStatus({
        organizationId: task.organizationId,
        taskId: task.id,
        toStatus: 'BLOCKED',
        reason: 'Agen yang ditugaskan tidak aktif atau tidak ditemukan.',
        actorType: 'system',
        actorName: 'Agent Runtime',
        extraFields: {
          lastError: 'Agent inactive',
          lockedBy: null,
          lockToken: null,
          lockedAt: null,
          leaseExpiresAt: null,
        },
        expectedLockToken: lockToken,
      });
      return;
    }

    // Guardrail A: High-Autonomy Level 1 / Level 2 / Level 3 Backend Enforcement
    const classification = classifyAutonomyLevel(
      `${task.title} ${task.instructions} ${task.expectedOutput}`,
    );
    const effectiveLevel = Math.max(task.autonomyLevel || 1, classification.level) as 1 | 2 | 3;

    const approvalAlreadyApproved = await (async () => {
      if (!task.approvalId) return false;
      const [appr] = await db
        .select()
        .from(agentApprovals)
        .where(eq(agentApprovals.id, task.approvalId));
      return appr?.status === 'Disetujui';
    })();

    if ((effectiveLevel === 3 || task.requiresApproval) && !approvalAlreadyApproved) {
      let approvalId = task.approvalId;
      if (!approvalId) {
        const actionType =
          classification.level === 3
            ? classification.reason
            : 'Level 3 — Persetujuan Kebijakan Owner';
        const [approvalRow] = await db
          .insert(agentApprovals)
          .values({
            organizationId: task.organizationId,
            agentId: agent.id,
            title: `[${task.code}] ${task.title}`,
            actionType,
            summary: `Agen ${agent.name} (${agent.roleTitle}) meminta persetujuan Owner (Level 3 Autonomy Gate): ${task.instructions.slice(0, 260)}`,
            requestedByName: agent.name,
            status: 'Menunggu',
          })
          .returning();
        approvalId = approvalRow.id;
      }

      await setAgentLiveState(
        task.organizationId,
        agent.id,
        'Waiting Approval',
        `Menunggu persetujuan Owner [${task.code}]`,
        task.code,
      );

      await db.insert(autonomousAgentRuns).values({
        organizationId: task.organizationId,
        commandId: command.id,
        taskId: task.id,
        projectId: task.projectId,
        agentId: agent.id,
        agentName: agent.name,
        model: EXECUTION_MODEL,
        inputSummary: task.instructions.slice(0, 320),
        status: 'NEEDS_APPROVAL',
        outputSummary: `Ditahan oleh backend Level 3 Approval Gate (${classification.reason}).`,
        durationMs: Date.now() - startedAt,
        completedAt: new Date(),
      });

      await transitionTaskStatus({
        organizationId: task.organizationId,
        taskId: task.id,
        toStatus: 'NEEDS_APPROVAL',
        reason: `Level 3 Autonomy Gate: memerlukan persetujuan Owner (${classification.reason}).`,
        actorType: 'agent',
        actorName: agent.name,
        extraFields: {
          autonomyLevel: 3,
          requiresApproval: true,
          approvalId,
          lockedBy: null,
          lockToken: null,
          lockedAt: null,
          leaseExpiresAt: null,
        },
        expectedLockToken: lockToken,
      });

      if (task.channelId) {
        await postAgentChatMessage({
          organizationId: task.organizationId,
          channelId: task.channelId,
          projectId: task.projectId,
          autonomousTaskId: task.id,
          senderAgentId: agent.id,
          senderName: agent.name,
          senderRoleLabel: `Agen ${agent.department}`,
          messageType: 'notification',
          content: `🛡️ **Gerbang Otonomi Level 3 — Menunggu Persetujuan Owner** [${task.code}] *${task.title}*.\n• **Kategori**: ${classification.reason}\n• Eksekusi ditahan oleh backend sampai Owner menyetujui di Command Center atau Office Pusat.`,
        });
      }

      await db
        .update(autonomousCommands)
        .set({ status: 'NEEDS_APPROVAL', updatedAt: new Date() })
        .where(eq(autonomousCommands.id, command.id));

      broadcastToOrganization(task.organizationId, {
        type: 'autonomous:command_updated',
        payload: { commandId: command.id, status: 'NEEDS_APPROVAL' },
      });
      return;
    }

    // Guardrail B: Atomic Step & Budget Ceiling Reservation (safe under parallel execution)
    const stepReservation = await reserveCommandStepAtomic(command.id);
    if (!stepReservation.allowed) {
      const reason =
        stepReservation.reason ?? 'Batas anggaran atau langkah eksekusi proyek telah tercapai.';
      await setAgentLiveState(
        task.organizationId,
        agent.id,
        'Blocked',
        `Tertahan batas kontrol [${task.code}]`,
        task.code,
      );
      await transitionTaskStatus({
        organizationId: task.organizationId,
        taskId: task.id,
        toStatus: 'BLOCKED',
        reason,
        actorType: 'system',
        actorName: 'Safety Guardrail',
        extraFields: {
          lastError: reason,
          deadLetterReason: reason,
          lockedBy: null,
          lockToken: null,
          lockedAt: null,
          leaseExpiresAt: null,
        },
        expectedLockToken: lockToken,
      });
      return;
    }

    // Step 2: Create persistent Autonomous Agent Run record + Transition to ACCEPTED -> IN_PROGRESS
    const [runRow] = await db
      .insert(autonomousAgentRuns)
      .values({
        organizationId: task.organizationId,
        commandId: command.id,
        taskId: task.id,
        projectId: task.projectId,
        agentId: agent.id,
        agentName: agent.name,
        model: EXECUTION_MODEL,
        inputSummary: `[${task.code}] ${task.title} — ${task.instructions.slice(0, 260)}`,
        status: 'RUNNING',
      })
      .returning();
    runId = runRow.id;

    const acceptedRow = await transitionTaskStatus({
      organizationId: task.organizationId,
      taskId: task.id,
      toStatus: 'ACCEPTED',
      reason: `${agent.name} memverifikasi izin (Level ${effectiveLevel}, attempt #${task.executionAttempt || 1}) & menerima tugas ${task.code}.`,
      actorType: 'agent',
      actorName: agent.name,
      extraFields: {
        autonomyLevel: effectiveLevel,
        startedAt: task.startedAt ?? new Date(),
      },
      expectedLockToken: lockToken,
    });
    if (!acceptedRow) {
      throw new LockLostError(task.code);
    }

    await saveTaskCheckpoint(
      task.id,
      'accepted',
      { runId, autonomyLevel: effectiveLevel, attempt: task.executionAttempt },
      lockToken,
    );

    const activeVisualState = inferActiveLiveState(agent.department, task.title);
    await setAgentLiveState(
      task.organizationId,
      agent.id,
      activeVisualState,
      `${activeVisualState === 'Researching' ? 'Meriset' : 'Mengerjakan'} [${task.code}] ${task.title.slice(0, 56)}`,
      task.code,
    );

    if (task.channelId) {
      broadcastAgentTyping(task.organizationId, task.channelId, agent.name, true);
    }

    const inProgRow = await transitionTaskStatus({
      organizationId: task.organizationId,
      taskId: task.id,
      toStatus: 'IN_PROGRESS',
      reason: `${agent.name} menyusun rencana kerja & menjalankan tools berizin (Level ${effectiveLevel}).`,
      actorType: 'agent',
      actorName: agent.name,
      expectedLockToken: lockToken,
    });
    if (!inProgRow) {
      throw new LockLostError(task.code);
    }

    if (controller.signal.aborted) {
      throw controller.signal.reason;
    }

    // Step 3: Load permitted context & memories
    const depIds = parseNumberArray(task.dependsOnTaskIdsJson);
    const upstreamOutputs = allCommandTasks
      .filter((t) => depIds.includes(t.id) && t.outputText)
      .map((t) => `[${t.code} - ${t.title}]:\n${(t.outputText ?? '').slice(0, 900)}`)
      .join('\n\n');

    const agentMems = await db
      .select()
      .from(agentMemories)
      .where(
        and(
          eq(agentMemories.organizationId, task.organizationId),
          eq(agentMemories.agentId, agent.id),
        ),
      )
      .orderBy(desc(agentMemories.createdAt))
      .limit(5);

    const dataPermissions = safeJsonArray(agent.dataPermissionsJson);
    const actionPermissions = safeJsonArray(agent.actionPermissionsJson);
    const skills = safeJsonArray(agent.skillsJson);
    const tools = safeJsonArray(agent.toolsJson);

    const orgMemories = await searchMemoryContextForAgent(
      task.organizationId,
      `${task.title} ${task.description}`,
      {
        agentCode: agent.code,
        department: agent.department,
        dataPermissions,
        projectId: task.projectId,
      },
      4,
    );

    await saveTaskCheckpoint(
      task.id,
      'context_loaded',
      { runId, upstreamCount: depIds.length, orgMemoryCount: orgMemories.length },
      lockToken,
    );

    if (controller.signal.aborted) {
      throw controller.signal.reason;
    }

    // Enforce hard execution timeout with cooperative cancellation via AbortController
    // Started here so timeoutMs bounds the actual agent/AI execution phase rather than DB setup overhead.
    timeoutTimer = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort(new TaskTimeoutError(effectiveTimeoutMs, task.code));
      }
    }, effectiveTimeoutMs);

    const llmStart = Date.now();
    let parsedOutput: AgentWorkOutput;
    let promptTokens = 420;
    let completionTokens = 520;
    let modelUsed = EXECUTION_MODEL;

    if (options?.executor) {
      parsedOutput = await raceWithAbort(
        options.executor({ command, task, agent, signal: controller.signal }),
        controller.signal,
      );
      promptTokens = parsedOutput.promptTokens ?? 320;
      completionTokens = parsedOutput.completionTokens ?? 280;
      modelUsed = parsedOutput.model ?? EXECUTION_MODEL;
    } else {
      const peerAgents = await db
        .select()
        .from(agentProfiles)
        .where(
          and(
            eq(agentProfiles.organizationId, task.organizationId),
            eq(agentProfiles.status, 'Aktif'),
          ),
        );

      const eligiblePeers = peerAgents
        .filter((p) => p.id !== agent.id && !p.code.includes('COORD'))
        .map(
          (p) =>
            `id=${p.id} | ${p.name} | ${p.roleTitle} | Dept: ${p.department} | Skills: ${safeJsonArray(p.skillsJson).join(', ')}`,
        )
        .join('\n');

      const revisionHint = task.verificationNotes
        ? `\nCATATAN REVISI WAJIB DIPERBAIKI:\n${task.verificationNotes}\n`
        : '';

      const ai = getGenAiClient();
      if (!ai) {
        throw new Error('GEMINI_API_KEY tidak tersedia pada server untuk menjalankan agen otonom.');
      }

      const response = await raceWithAbort(
        ai.models.generateContent({
          model: EXECUTION_MODEL,
          contents: `Anda adalah ${agent.name} (${agent.roleTitle}, Departemen ${agent.department}) di organisasi AI-First Office AI.

SYSTEM INSTRUCTIONS:
${agent.systemInstructions || agent.description}

BATASAN IZIN & OTONOMI (LEVEL ${effectiveLevel}):
- Skills: ${skills.join(', ') || 'Analisis Operasional'}
- Tools Berizin: ${tools.join(', ') || 'Analisis Dokumen, Penyusunan Rencana, Pelaporan Internal'}
- Izin Data: ${dataPermissions.join(', ') || 'Data Proyek Internal'}
- Izin Tindakan: ${actionPermissions.join(', ') || 'Analisis & Draf Rekomendasi'}
- ATURAN KERAS KEJUJURAN: DILARANG mengaku telah melakukan tindakan eksternal (transfer dana, menghapus database, publikasi publik, atau mengubah hak akses). Hanya gunakan tools berizin di atas dan hasilkan bukti kerja nyata yang dapat diverifikasi.

KONTEKS PERINTAH OWNER [${command.code}]:
- Tujuan Proyek: ${command.objective}
- Perintah Asli: ${command.commandText}

TUGAS ANDA [${task.code}]:
- Judul: ${task.title}
- Deskripsi: ${task.description}
- Instruksi: ${task.instructions}
- Kriteria Keberhasilan (Acceptance Criteria): ${task.acceptanceCriteria}
- Output Diharapkan: ${task.expectedOutput}
${revisionHint}
HASIL TUGAS SEBELUMNYA:
${upstreamOutputs || '(Tidak ada dependency sebelumnya)'}

MEMORI AGEN TERAKHIR:
${agentMems.map((m) => `- [${m.sourceRef}] ${m.content}`).join('\n') || '(Belum ada memori khusus)'}

PENGETAHUAN ORGANISASI RELEVAN (NEURAL NETWORK):
${orgMemories.map((m) => `- [${m.code}] ${m.title}: ${m.snippet}`).join('\n') || '(Belum ada catatan terkait)'}

AGEN SPESIALIS LAIN (delegasikan HANYA jika benar-benar butuh keahlian lintas divisi dan kedalaman ${task.delegationDepth} < 2):
${eligiblePeers}

Jalankan tugas secara rinci, konkret, terstruktur, dan berbasis bukti. Jawab dalam Bahasa Indonesia profesional.`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                workPlan: { type: Type.STRING },
                deliverable: { type: Type.STRING },
                chatUpdate: { type: Type.STRING },
                artifactTitle: { type: Type.STRING },
                artifactSummary: { type: Type.STRING },
                memoryNote: { type: Type.STRING },
                usedTools: { type: Type.ARRAY, items: { type: Type.STRING } },
                needsHandoff: { type: Type.BOOLEAN },
                handoffTargetAgentId: { type: Type.INTEGER },
                handoffObjective: { type: Type.STRING },
                handoffInstructions: { type: Type.STRING },
                handoffExpectedOutput: { type: Type.STRING },
              },
              required: [
                'workPlan',
                'deliverable',
                'chatUpdate',
                'artifactTitle',
                'artifactSummary',
                'memoryNote',
                'usedTools',
                'needsHandoff',
              ],
            },
          },
        }),
        controller.signal,
      );

      const usage = response.usageMetadata;
      promptTokens = usage?.promptTokenCount ?? 420;
      completionTokens = usage?.candidatesTokenCount ?? 520;
      parsedOutput = JSON.parse(response.text ?? '{}') as AgentWorkOutput;
    }

    if (controller.signal.aborted) {
      throw controller.signal.reason;
    }

    const llmLatency = Date.now() - llmStart;
    const totalTokens = promptTokens + completionTokens;
    const runCostUsd = estimateCostUsd(modelUsed, promptTokens, completionTokens);

    await recordAiUsage({
      organizationId: task.organizationId,
      commandId: command.id,
      taskId: task.id,
      agentId: agent.id,
      agentName: agent.name,
      model: modelUsed,
      operation: 'agent_task_execution',
      promptTokens,
      completionTokens,
      latencyMs: llmLatency,
      status: 'success',
    });

    // Enforce tool permission filtering
    const allowedTools = new Set(tools.map((t) => t.toLowerCase()));
    const verifiedTools = (parsedOutput.usedTools ?? []).filter(
      (t) =>
        allowedTools.size === 0 ||
        allowedTools.has(t.toLowerCase()) ||
        tools.some((at) => at.toLowerCase().includes(t.toLowerCase())),
    );
    const recordedTools = verifiedTools.length > 0 ? verifiedTools : tools.slice(0, 2);

    await saveTaskCheckpoint(task.id, 'llm_completed', { runId, totalTokens }, lockToken);

    // Abort cleanly without overwriting state if Owner triggered Emergency Stop or lock was lost
    const latestControl = await getOrCreateControlState(task.organizationId);
    if (latestControl.emergencyStopped) {
      if (runId) {
        await db
          .update(autonomousAgentRuns)
          .set({
            status: 'INTERRUPTED',
            errorText: 'Eksekusi dihentikan karena Emergency Stop Owner aktif.',
            durationMs: Date.now() - startedAt,
            completedAt: new Date(),
          })
          .where(eq(autonomousAgentRuns.id, runId));
      }
      return;
    }
    if (controller.signal.aborted) {
      throw controller.signal.reason;
    }

    // Step 4: Persist work artifact into Documents table
    const artifacts: Array<{ title: string; type: string; documentId?: number; summary: string }> = [];
    if (parsedOutput.artifactTitle && parsedOutput.deliverable) {
      const docCode = `DOC-${task.code}`;
      const [doc] = await db
        .insert(documents)
        .values({
          organizationId: task.organizationId,
          officeId: command.officeId,
          projectId: task.projectId,
          code: docCode,
          title: parsedOutput.artifactTitle.slice(0, 140),
          category: `Deliverable ${agent.department}`,
          summary: parsedOutput.artifactSummary.slice(0, 280),
          contentText: `## Rencana Kerja\n${parsedOutput.workPlan}\n\n## Hasil Kerja (${agent.name})\n${parsedOutput.deliverable}`,
          accessLevel: 'office_pusat',
          allowedDepartmentsJson: JSON.stringify([agent.department, 'Lintas Divisi']),
          versionLabel: `v1.${task.retryCount}`,
        })
        .returning();

      artifacts.push({
        title: doc.title,
        type: 'document',
        documentId: doc.id,
        summary: doc.summary,
      });

      await indexMemoryEmbedding({
        organizationId: task.organizationId,
        entityType: 'document',
        entityId: doc.id,
        code: doc.code,
        title: doc.title,
        contentText: `${doc.summary}\n${parsedOutput.deliverable.slice(0, 1800)}`,
        accessScope: 'office_pusat',
        verificationStatus: 'draft',
        sourceRef: `Dokumen ${doc.code} oleh ${agent.name}`,
        ownerName: agent.name,
      });
    }

    await saveTaskCheckpoint(
      task.id,
      'artifacts_saved',
      { runId, artifactCount: artifacts.length },
      lockToken,
    );

    // Step 5: Save agent memory
    if (parsedOutput.memoryNote) {
      await db.insert(agentMemories).values({
        organizationId: task.organizationId,
        agentId: agent.id,
        commandId: command.id,
        projectId: task.projectId,
        memoryType: 'task_execution',
        content: parsedOutput.memoryNote.slice(0, 600),
        sourceRef: `${command.code}/${task.code}`,
      });

      await db
        .update(agentProfiles)
        .set({ memorySummary: parsedOutput.memoryNote.slice(0, 280) })
        .where(eq(agentProfiles.id, agent.id));
    }

    // Step 6: Live Communication & Optional Structured Handoff
    await setAgentLiveState(
      task.organizationId,
      agent.id,
      'Communicating',
      `Mengirim hasil & koordinasi [${task.code}] di Chat Grup`,
      task.code,
    );

    if (
      parsedOutput.needsHandoff &&
      parsedOutput.handoffTargetAgentId &&
      parsedOutput.handoffObjective &&
      task.delegationDepth < 2 &&
      allCommandTasks.length < 8
    ) {
      const allHandoffs = await db
        .select()
        .from(taskHandoffs)
        .where(eq(taskHandoffs.commandId, command.id));
      const chain = extractChainFromHandoffs(task.id, allHandoffs);

      await createStructuredHandoff({
        organizationId: task.organizationId,
        commandId: command.id,
        projectId: task.projectId,
        channelId: task.channelId,
        sourceTaskId: task.id,
        fromAgentId: agent.id,
        toAgentId: parsedOutput.handoffTargetAgentId,
        objective: parsedOutput.handoffObjective,
        instructions: parsedOutput.handoffInstructions ?? parsedOutput.handoffObjective,
        contextSummary: `Konteks dari ${task.code}: ${parsedOutput.artifactSummary}`,
        sourceRefs: artifacts.map((a) => `${a.title} (DOC)`),
        expectedOutput: parsedOutput.handoffExpectedOutput ?? 'Tinjauan atau lanjutan spesialis',
        currentDepth: task.delegationDepth,
        existingChain: chain,
      });
    }

    if (task.channelId) {
      broadcastAgentTyping(task.organizationId, task.channelId, agent.name, false);
      await postAgentChatMessage({
        organizationId: task.organizationId,
        channelId: task.channelId,
        projectId: task.projectId,
        autonomousTaskId: task.id,
        senderAgentId: agent.id,
        senderName: agent.name,
        senderRoleLabel: `Agen ${agent.department}`,
        messageType: artifacts.length > 0 ? 'artifact' : 'chat',
        content: `✅ **[${task.code}] ${task.title}** (Otonomi Level ${effectiveLevel}) dikirim untuk verifikasi Chief Coordinator.\n\n${parsedOutput.chatUpdate}\n\n📄 **Dokumen Kerja**: ${parsedOutput.artifactTitle}\n🛠️ **Tools Digunakan**: ${recordedTools.join(', ')}`,
        citations: artifacts.map((a) => ({
          sourceType: 'document',
          title: a.title,
          code: `DOC-${task.code}`,
        })),
      });
    }

    // Step 7: Finalize Autonomous Agent Run record
    const elapsedMs = Date.now() - startedAt;
    const sourceRefs = [
      ...orgMemories.map((m) => `${m.code}: ${m.title}`),
      ...artifacts.map((a) => `DOC-${task.code}: ${a.title}`),
    ];

    if (runId) {
      await db
        .update(autonomousAgentRuns)
        .set({
          model: modelUsed,
          toolCallsJson: JSON.stringify(recordedTools),
          outputSummary: parsedOutput.artifactSummary.slice(0, 400),
          sourcesJson: JSON.stringify(sourceRefs),
          status: 'COMPLETED',
          promptTokens,
          completionTokens,
          totalTokens,
          estimatedCostUsd: runCostUsd.toFixed(6),
          durationMs: elapsedMs,
          completedAt: new Date(),
        })
        .where(eq(autonomousAgentRuns.id, runId));
    }

    // Step 8: Fenced transition IN_PROGRESS -> REVIEW (strictly requires Chief Coordinator verification)
    await saveTaskCheckpoint(task.id, 'review_submitted', { runId }, lockToken);
    const reviewRow = await transitionTaskStatus({
      organizationId: task.organizationId,
      taskId: task.id,
      toStatus: 'REVIEW',
      reason: `${agent.name} menyelesaikan run #${runId} dalam ${elapsedMs}ms dan mengirim hasil untuk verifikasi acceptance criteria.`,
      actorType: 'agent',
      actorName: agent.name,
      extraFields: {
        workPlan: parsedOutput.workPlan,
        outputText: parsedOutput.deliverable,
        outputArtifactsJson: JSON.stringify(artifacts),
        lastError: null,
        lockedBy: null,
        lockToken: null,
        lockedAt: null,
        leaseExpiresAt: null,
      },
      expectedLockToken: lockToken,
    });
    if (!reviewRow) {
      throw new LockLostError(task.code);
    }

    // Atomically accumulate task execution duration
    await db
      .update(autonomousTasks)
      .set({
        totalDurationMs: sql`${autonomousTasks.totalDurationMs} + ${Math.max(0, elapsedMs)}`,
        updatedAt: new Date(),
      })
      .where(eq(autonomousTasks.id, task.id));

    await setAgentLiveState(
      task.organizationId,
      agent.id,
      'Reviewing',
      `Menunggu verifikasi Chief Coordinator [${task.code}]`,
      task.code,
    );

    await recordActivity({
      organizationId: task.organizationId,
      projectId: task.projectId,
      eventType: 'autonomous_task_review',
      title: `${agent.name} mengirim hasil [${task.code}]`,
      summary: parsedOutput.artifactSummary.slice(0, 180),
      actorName: agent.name,
      sourceType: 'autonomous_task',
      sourceId: task.id,
      sourceLabel: task.code,
    });
  } catch (error) {
    const isLockLost = error instanceof LockLostError;
    const isTimeout = error instanceof TaskTimeoutError;
    const errMsg = error instanceof Error ? error.message : String(error);
    const elapsedMs = Date.now() - startedAt;

    if (task.channelId) {
      broadcastAgentTyping(task.organizationId, task.channelId, 'Agen AI', false);
    }

    // If lock was legitimately taken over by another worker, mark our run INTERRUPTED and exit without clobbering task state
    if (isLockLost) {
      if (runId) {
        await db
          .update(autonomousAgentRuns)
          .set({
            status: 'INTERRUPTED',
            errorText: errMsg.slice(0, 500),
            durationMs: elapsedMs,
            completedAt: new Date(),
          })
          .where(eq(autonomousAgentRuns.id, runId));
      }
      return;
    }

    console.error(`[AgentRuntime] Task ${task.code} ${isTimeout ? 'timed out' : 'failed'}:`, errMsg);

    if (runId) {
      await db
        .update(autonomousAgentRuns)
        .set({
          status: isTimeout ? 'TIMEOUT' : 'FAILED',
          errorText: errMsg.slice(0, 500),
          durationMs: elapsedMs,
          completedAt: new Date(),
        })
        .where(eq(autonomousAgentRuns.id, runId));
    }

    if (task.assignedAgentId) {
      await incrementAgentFailedCount(task.assignedAgentId);
      await setAgentLiveState(
        task.organizationId,
        task.assignedAgentId,
        'Blocked',
        isTimeout ? `Timeout pada [${task.code}]` : `Gangguan pada [${task.code}]`,
        task.code,
      );
    }

    await recordAiUsage({
      organizationId: task.organizationId,
      commandId: command.id,
      taskId: task.id,
      agentId: task.assignedAgentId,
      agentName: 'Agent Runtime',
      model: EXECUTION_MODEL,
      operation: isTimeout ? 'agent_task_timeout' : 'agent_task_execution',
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: elapsedMs,
      status: 'error',
    });

    await transitionTaskStatus({
      organizationId: task.organizationId,
      taskId: task.id,
      toStatus: 'FAILED',
      reason: isTimeout
        ? `Timeout eksekusi dibatalkan (${effectiveTimeoutMs}ms): ${errMsg.slice(0, 200)}`
        : `Eksekusi gagal: ${errMsg.slice(0, 220)}`,
      actorType: 'system',
      actorName: 'Agent Runtime',
      extraFields: {
        lastError: errMsg.slice(0, 500),
        lockedBy: null,
        lockToken: null,
        lockedAt: null,
        leaseExpiresAt: null,
      },
      expectedLockToken: lockToken,
    });

    await db
      .update(autonomousTasks)
      .set({
        totalDurationMs: sql`${autonomousTasks.totalDurationMs} + ${Math.max(0, elapsedMs)}`,
        updatedAt: new Date(),
      })
      .where(eq(autonomousTasks.id, task.id));
  } finally {
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    await releaseTaskLock(task.id, lockOwner, lockToken);
  }
}
