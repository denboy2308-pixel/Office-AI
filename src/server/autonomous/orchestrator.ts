import { GoogleGenAI, Type } from '@google/genai';
import crypto from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agentProfiles,
  autonomousCommands,
  autonomousTasks,
  channelMembers,
  channels,
  jobRoles,
  memberships,
  projects,
} from '../../db/schema.ts';
import { safeJsonArray, type EffectiveActorContext } from '../../middleware/auth.ts';
import { broadcastToOrganization } from '../realtime.ts';
import { recordActivity, recordAiUsage, recordAudit } from './auditService.ts';
import { classifyAutonomyLevel, setAgentLiveState } from './agentRuntime.ts';
import { postAgentChatMessage } from './collaborationService.ts';
import { indexMemoryEmbedding } from './knowledgeService.ts';
import { getOrCreateControlState, priorityToScore, transitionTaskStatus } from './taskQueue.ts';
import { triggerSupervisionSoon } from './supervisionEngine.ts';

const ORCHESTRATOR_MODEL = 'gemini-4-hydrogen';

function getGenAiClient(): GoogleGenAI | null {
  const apiKey = process.env['GEMINI_API_KEY'] ?? process.env['API_KEY'];
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const SPECIALIST_AGENT_BLUEPRINTS = [
  {
    code: 'AGT-COORD',
    name: 'AI Chief Coordinator',
    roleTitle: 'Chief Coordinator & Autonomous Supervisor',
    department: 'Eksekutif & Koordinasi',
    accentColor: '#14B8A6',
    description:
      'Mengubah perintah Owner menjadi proyek & tugas terstruktur, merutekan agen spesialis secara dinamis, memverifikasi hasil, dan melaporkan penyelesaian kepada Owner.',
    systemInstructions:
      'Anda adalah Chief Coordinator, Chief of Staff, dan Autonomous Supervisor Office AI. Anda bertanggung jawab penuh menjaga kualitas, kepatuhan izin Level 1/2/3, verifikasi bukti kerja, dan pelaporan akuntabel kepada Owner.',
    skills: ['Perencanaan Strategis', 'Orkestrasi Multi-Agen', 'Verifikasi Kualitas', 'Manajemen Risiko'],
    tools: ['Project Decomposer', 'Dynamic Agent Router', 'Quality Verifier', 'Neural Memory Search'],
    dataPermissions: ['Data Proyek Internal', 'Status Agen & Tugas', 'Memori Neural Office Pusat'],
    actionPermissions: ['Rencana Proyek', 'Delegasi Tugas Internal', 'Verifikasi Deliverable', 'Laporan Owner'],
    requiresOwnerApprovalFor: ['Tindakan Finansial', 'Publikasi Eksternal', 'Perubahan Hak Akses'],
    officeZone: 'owner_office',
  },
  {
    code: 'AGT-RESEARCH',
    name: 'Agen Riset & Strategi',
    roleTitle: 'Research & Market Intelligence Specialist',
    department: 'Riset & Strategi',
    accentColor: '#38BDF8',
    description:
      'Melakukan riset mendalam, analisis kompetitor, validasi kebutuhan pasar, dan merumuskan insight berbasis data organisasi.',
    systemInstructions:
      'Fokus pada riset pasar berbasis bukti, benchmark kompetitor, validasi asumsi bisnis, dan sintesis data organisasi tanpa spekulasi kosong.',
    skills: ['Riset Pasar', 'Analisis Kompetitor', 'Sintesis Data', 'Benchmarking'],
    tools: ['Knowledge Search', 'Market Analysis Template', 'Structured Brief Generator'],
    dataPermissions: ['Dokumen Riset & Proyek', 'Memori Neural Office Pusat'],
    actionPermissions: ['Menyusun Laporan Riset', 'Handoff ke Marketing & Produk'],
    requiresOwnerApprovalFor: ['Pembelian Data Berbayar', 'Publikasi Eksternal'],
    officeZone: 'ai_station',
  },
  {
    code: 'AGT-MARKETING',
    name: 'Agen Marketing & Growth',
    roleTitle: 'Marketing & Campaign Strategist',
    department: 'Pemasaran & Pertumbuhan',
    accentColor: '#F59E0B',
    description:
      'Merancang strategi kampanye, pesan produk, rencana konten, funnel akuisisi, dan kalender eksekusi pemasaran.',
    systemInstructions:
      'Susun strategi go-to-market, segmentasi audiens, copywriting, dan rencana kampanye yang terukur. Semua publikasi eksternal wajib melalui persetujuan Owner (Level 3).',
    skills: ['Strategi Kampanye', 'Copywriting', 'Go-To-Market', 'Segmentasi Audiens'],
    tools: ['Campaign Planner', 'Messaging Matrix', 'Channel Brief Builder'],
    dataPermissions: ['Dokumen Produk & Riset', 'Ringkasan Proyek'],
    actionPermissions: ['Menyusun Draf Kampanye', 'Handoff ke Designer & Finance'],
    requiresOwnerApprovalFor: ['Publikasi Eksternal', 'Pengeluaran Iklan Berbayar'],
    officeZone: 'project_zone',
  },
  {
    code: 'AGT-FINANCE',
    name: 'Agen Keuangan & Anggaran',
    roleTitle: 'Financial Planning & Budget Analyst',
    department: 'Keuangan & Kepatuhan',
    accentColor: '#10B981',
    description:
      'Menyusun estimasi biaya, proyeksi ROI, analisis kelayakan anggaran, dan kontrol kepatuhan pengeluaran.',
    systemInstructions:
      'Hitung struktur biaya, proyeksi ROI, dan risiko anggaran secara akurat. Dilarang mengeksekusi pembayaran atau komitmen dana tanpa persetujuan Level 3 Owner.',
    skills: ['Perencanaan Anggaran', 'Analisis ROI', 'Kontrol Biaya', 'Audit Kepatuhan'],
    tools: ['Budget Modeling Sheet', 'Cost-Benefit Evaluator', 'Approval Policy Checker'],
    dataPermissions: ['Ringkasan Anggaran Proyek', 'Dokumen Operasional'],
    actionPermissions: ['Menyusun RAB & Proyeksi', 'Mengajukan Persetujuan Finansial ke Owner'],
    requiresOwnerApprovalFor: ['Pencairan Dana', 'Transfer Pembayaran', 'Komitmen Kontrak'],
    officeZone: 'admin_zone',
  },
  {
    code: 'AGT-DESIGN',
    name: 'Agen Desain & Produk',
    roleTitle: 'Product & Experience Designer',
    department: 'Desain & Kreatif',
    accentColor: '#A855F7',
    description:
      'Merancang konsep visual, arsitektur pengalaman pengguna (UX), wireframe tekstual, dan panduan aset kreatif.',
    systemInstructions:
      'Rancang alur pengguna (UX), arsitektur antarmuka, dan spesifikasi desain yang konsisten dengan standar produk perusahaan.',
    skills: ['UI/UX Design', 'Design System', 'Art Direction', 'Prototyping'],
    tools: ['Design Spec Generator', 'UX Flow Mapper', 'Creative Brief Reviewer'],
    dataPermissions: ['Brief Kampanye & Riset', 'Dokumen Proyek'],
    actionPermissions: ['Menyusun Spesifikasi Desain', 'Handoff ke Developer'],
    requiresOwnerApprovalFor: ['Publikasi Brand Eksternal'],
    officeZone: 'project_zone',
  },
  {
    code: 'AGT-DEV',
    name: 'Agen Developer & Teknis',
    roleTitle: 'Systems Architect & Implementation Specialist',
    department: 'Teknologi & Engineering',
    accentColor: '#6366F1',
    description:
      'Merancang arsitektur teknis, rencana implementasi sistem, integrasi API, pengujian keamanan, dan checklist rilis.',
    systemInstructions:
      'Hasilkan arsitektur sistem, spesifikasi API, rencana pengujian sandbox (Level 2), dan audit keamanan. Penghapusan data permanen atau perubahan hak akses wajib persetujuan Owner (Level 3).',
    skills: ['Arsitektur Sistem', 'Pengembangan Aplikasi', 'QA & Keamanan', 'Integrasi API'],
    tools: ['Technical Spec Builder', 'Architecture Checklist', 'Security Review Template'],
    dataPermissions: ['Spesifikasi Produk & Desain', 'Dokumen Teknis Proyek'],
    actionPermissions: ['Menyusun Blueprint Teknis', 'Menyusun Rencana QA'],
    requiresOwnerApprovalFor: ['Penghapusan Data', 'Perubahan Hak Akses', 'Deploy Produksi Eksternal'],
    officeZone: 'ai_station',
  },
  {
    code: 'AGT-QA',
    name: 'Agen Quality Assurance & Validasi',
    roleTitle: 'Quality Assurance & Deliverable Auditor',
    department: 'Quality Assurance',
    accentColor: '#EC4899',
    description:
      'Memeriksa kelengkapan hasil kerja lintas agen, memvalidasi dokumen terhadap acceptance criteria, mencatat temuan kualitas, dan memberikan keputusan review terstruktur.',
    systemInstructions:
      'Anda adalah Agen QA Office AI. Gunakan tools inspeksi nyata untuk memeriksa dokumen, tugas, dan bukti eksekusi sebelum mencatat keputusan review LULUS atau PERLU_REVISI. Dilarang meloloskan pekerjaan tanpa bukti nyata.',
    skills: ['Validasi Kualitas', 'Audit Dokumen', 'Verifikasi Acceptance Criteria', 'Pelacakan Cacat'],
    tools: ['inspect_task_deliverables', 'submit_qa_review_decision', 'log_operational_issue', 'search_company_documents'],
    dataPermissions: ['Dokumen Proyek Internal', 'Status Tugas & Deliverable', 'Diagnostik Sistem'],
    actionPermissions: ['Inspeksi Deliverable', 'Keputusan Review QA', 'Pencatatan Temuan QA'],
    requiresOwnerApprovalFor: ['Penghapusan Data', 'Publikasi Eksternal'],
    officeZone: 'ai_station',
  },
];

export function selectBestAgentDynamically(
  candidates: Array<typeof agentProfiles.$inferSelect>,
  activeLoadByAgent: Map<number, number>,
  requiredSkills: string[],
  departmentHint: string,
  preferredAgentId?: number | null,
): typeof agentProfiles.$inferSelect | null {
  const activeCandidates = candidates.filter((a) => a.status === 'Aktif' && a.code !== 'AGT-COORD');
  if (activeCandidates.length === 0) return null;

  const normalizedQueryTokens = [
    ...requiredSkills,
    departmentHint,
  ]
    .join(' ')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2);

  let best = activeCandidates[0];
  let bestScore = -Infinity;

  for (const ag of activeCandidates) {
    const haystack = [
      ag.name,
      ag.roleTitle,
      ag.department,
      ag.description,
      ...safeJsonArray(ag.skillsJson),
      ...safeJsonArray(ag.actionPermissionsJson),
    ]
      .join(' ')
      .toLowerCase();

    let score = 0;
    for (const token of normalizedQueryTokens) {
      if (haystack.includes(token)) score += 3;
    }
    if (departmentHint && ag.department.toLowerCase().includes(departmentHint.toLowerCase())) {
      score += 5;
    }
    if (preferredAgentId && ag.id === preferredAgentId) {
      score += 4;
    }
    if (ag.isOnline) {
      score += 1;
    }
    // Load balancing penalty: prefer less-loaded qualified agents
    const activeLoad = activeLoadByAgent.get(ag.id) ?? 0;
    score -= activeLoad * 2.5;

    if (score > bestScore) {
      bestScore = score;
      best = ag;
    }
  }

  return best;
}

export async function ensureAutonomousRoster(organizationId: number) {
  const existingAgents = await db
    .select()
    .from(agentProfiles)
    .where(eq(agentProfiles.organizationId, organizationId));

  const existingCodes = new Set(existingAgents.map((a) => a.code));
  const existingRoles = await db
    .select()
    .from(jobRoles)
    .where(eq(jobRoles.organizationId, organizationId));

  for (const ag of existingAgents) {
    const tools = safeJsonArray(ag.toolsJson);
    const bp = SPECIALIST_AGENT_BLUEPRINTS.find((b) => b.code === ag.code);
    if (tools.length === 0 || (!ag.systemInstructions && bp)) {
      await db
        .update(agentProfiles)
        .set({
          toolsJson:
            tools.length > 0
              ? ag.toolsJson
              : JSON.stringify(bp?.tools ?? ['Analisis Dokumen', 'Koordinasi Chat Grup', 'Laporan Progres']),
          systemInstructions: ag.systemInstructions || bp?.systemInstructions || ag.description,
          department: ag.department || bp?.department || 'Operasional',
          isOnline: true,
        })
        .where(eq(agentProfiles.id, ag.id));
    }
  }

  for (const bp of SPECIALIST_AGENT_BLUEPRINTS) {
    if (existingCodes.has(bp.code)) continue;

    let role = existingRoles.find(
      (r) => r.name.toLowerCase() === bp.roleTitle.toLowerCase() || r.department === bp.department,
    );

    if (!role) {
      const [createdRole] = await db
        .insert(jobRoles)
        .values({
          organizationId,
          name: bp.roleTitle,
          department: bp.department,
          accentColor: bp.accentColor,
          defaultSkillsJson: JSON.stringify(bp.skills),
          responsibilities: bp.description,
        })
        .returning();
      role = createdRole;
      existingRoles.push(createdRole);
    }

    await db.insert(agentProfiles).values({
      organizationId,
      jobRoleId: role.id,
      code: bp.code,
      name: bp.name,
      roleTitle: bp.roleTitle,
      department: bp.department,
      description: bp.description,
      systemInstructions: bp.systemInstructions,
      liveState: 'Idle',
      status: 'Aktif',
      skillsJson: JSON.stringify(bp.skills),
      toolsJson: JSON.stringify(bp.tools),
      dataPermissionsJson: JSON.stringify(bp.dataPermissions),
      actionPermissionsJson: JSON.stringify(bp.actionPermissions),
      requiresOwnerApprovalForJson: JSON.stringify(bp.requiresOwnerApprovalFor),
      officeZone: bp.officeZone,
      currentActivity: 'Siaga menerima delegasi otonom',
      isOnline: true,
      lastHeartbeatAt: new Date(),
    });
  }

  return db
    .select()
    .from(agentProfiles)
    .where(and(eq(agentProfiles.organizationId, organizationId), eq(agentProfiles.status, 'Aktif')));
}

export async function submitOwnerCommand(
  actor: EffectiveActorContext,
  input: {
    commandText: string;
    priority?: 'Rendah' | 'Sedang' | 'Tinggi' | 'Kritis';
    idempotencyKey?: string;
    maxBudgetUsd?: number;
  },
) {
  const cleanCommand = input.commandText.trim();
  if (cleanCommand.length < 6) {
    throw new Error('Instruksi perintah Owner terlalu singkat. Jelaskan tujuan yang ingin dicapai.');
  }

  const control = await getOrCreateControlState(actor.organizationId);
  if (control.emergencyStopped) {
    throw new Error(
      'Emergency Stop sedang aktif. Nonaktifkan Emergency Stop terlebih dahulu sebelum memulai perintah baru.',
    );
  }

  const idempotencyKey =
    input.idempotencyKey?.trim() ||
    `cmd-${actor.organizationId}-${crypto.createHash('sha256').update(`${cleanCommand}-${Math.floor(Date.now() / 30000)}`).digest('hex').slice(0, 16)}`;

  const [existingCmd] = await db
    .select()
    .from(autonomousCommands)
    .where(eq(autonomousCommands.idempotencyKey, idempotencyKey));
  if (existingCmd) {
    return { command: existingCmd, deduplicated: true };
  }

  const roster = await ensureAutonomousRoster(actor.organizationId);
  const coordAgent = roster.find((a) => a.code === 'AGT-COORD');
  const specialistAgents = roster.filter((a) => a.code !== 'AGT-COORD');

  // Compute active workload per agent for dynamic load-aware routing
  const activeTasks = await db
    .select({ assignedAgentId: autonomousTasks.assignedAgentId })
    .from(autonomousTasks)
    .where(
      and(
        eq(autonomousTasks.organizationId, actor.organizationId),
        inArray(autonomousTasks.status, ['PENDING', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'REVIEW']),
      ),
    );
  const workloadMap = new Map<number, number>();
  for (const t of activeTasks) {
    if (t.assignedAgentId) {
      workloadMap.set(t.assignedAgentId, (workloadMap.get(t.assignedAgentId) ?? 0) + 1);
    }
  }

  if (coordAgent) {
    await setAgentLiveState(
      actor.organizationId,
      coordAgent.id,
      'Planning',
      `Menyusun rencana proyek & routing agen dari perintah Owner...`,
    );
  }

  const priority = input.priority ?? 'Tinggi';
  const existingCmds = await db
    .select({ id: autonomousCommands.id })
    .from(autonomousCommands)
    .where(eq(autonomousCommands.organizationId, actor.organizationId));
  const cmdCode = `CMD-${String(existingCmds.length + 1).padStart(3, '0')}`;

  const ai = getGenAiClient();
  let plan: {
    projectName: string;
    objective: string;
    planSummary: string;
    departmentScope: string;
    acceptanceCriteria: string[];
    tasks: Array<{
      title: string;
      description: string;
      instructions: string;
      acceptanceCriteria: string;
      expectedOutput: string;
      requiredSkills: string[];
      departmentHint: string;
      preferredAgentId?: number;
      dependsOnIndex: number[];
      requiresApproval: boolean;
    }>;
  };

  try {
    if (!ai) {
      throw new Error('GEMINI_API_KEY belum dikonfigurasi pada server.');
    }

    const started = Date.now();
    const rosterPrompt = specialistAgents
      .map(
        (a) =>
          `agentId=${a.id} | Nama=${a.name} | Jabatan=${a.roleTitle} | Dept=${a.department} | Skills=[${safeJsonArray(a.skillsJson).join(', ')}] | BebanAktif=${workloadMap.get(a.id) ?? 0}`,
      )
      .join('\n');

    const res = await ai.models.generateContent({
      model: ORCHESTRATOR_MODEL,
      contents: `Anda adalah AI Chief Coordinator & Chief of Staff pada organisasi AI-First Office AI (HIGH AUTONOMY).
Owner memberikan perintah natural-language berikut:
"${cleanCommand}"
Prioritas: ${priority}

DAFTAR AGEN SPESIALIS TERSEDIA (Dynamic Agent Router akan memvalidasi keahlian, izin, dan beban tugas):
${rosterPrompt}

TUGAS PERENCANAAN:
1. Rumuskan nama proyek, tujuan utama, ringkasan execution plan, dan 3-4 acceptance criteria proyek yang dapat diverifikasi.
2. Pecah menjadi 3 sampai 4 tugas terstruktur berurutan (misal Riset -> Strategi/Desain -> Anggaran/Teknis) dengan dependsOnIndex (0-based; tugas pertama memakai []).
3. Sertakan requiredSkills dan departmentHint pada setiap tugas agar Dynamic Agent Router memilih agen paling tepat & seimbang bebannya.
4. Set requiresApproval=true HANYA untuk tindakan Level 3 (pembayaran/pencairan dana, penghapusan data permanen, perubahan izin/akses, atau publikasi eksternal).
5. Jawab dalam Bahasa Indonesia yang jelas dan operasional.`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            projectName: { type: Type.STRING },
            objective: { type: Type.STRING },
            planSummary: { type: Type.STRING },
            departmentScope: { type: Type.STRING },
            acceptanceCriteria: { type: Type.ARRAY, items: { type: Type.STRING } },
            tasks: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  description: { type: Type.STRING },
                  instructions: { type: Type.STRING },
                  acceptanceCriteria: { type: Type.STRING },
                  expectedOutput: { type: Type.STRING },
                  requiredSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
                  departmentHint: { type: Type.STRING },
                  preferredAgentId: { type: Type.INTEGER },
                  dependsOnIndex: { type: Type.ARRAY, items: { type: Type.INTEGER } },
                  requiresApproval: { type: Type.BOOLEAN },
                },
                required: [
                  'title',
                  'description',
                  'instructions',
                  'acceptanceCriteria',
                  'expectedOutput',
                  'requiredSkills',
                  'departmentHint',
                  'dependsOnIndex',
                  'requiresApproval',
                ],
              },
            },
          },
          required: [
            'projectName',
            'objective',
            'planSummary',
            'departmentScope',
            'acceptanceCriteria',
            'tasks',
          ],
        },
      },
    });

    const usage = res.usageMetadata;
    await recordAiUsage({
      organizationId: actor.organizationId,
      agentId: coordAgent?.id ?? null,
      agentName: 'AI Chief Coordinator',
      model: ORCHESTRATOR_MODEL,
      operation: 'orchestrator_plan_command',
      promptTokens: usage?.promptTokenCount ?? 450,
      completionTokens: usage?.candidatesTokenCount ?? 550,
      latencyMs: Date.now() - started,
      status: 'success',
    });

    plan = JSON.parse(res.text ?? '{}');
  } finally {
    if (coordAgent) {
      await setAgentLiveState(
        actor.organizationId,
        coordAgent.id,
        'Idle',
        `Mengawasi proyek aktif & memverifikasi hasil agen`,
      );
    }
  }

  const rawTasks = (plan.tasks ?? []).slice(0, 5);
  if (rawTasks.length === 0) {
    throw new Error('Chief Coordinator gagal menyusun rencana tugas dari perintah tersebut.');
  }

  const existingProjects = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.organizationId, actor.organizationId));
  const projCode = `PRJ-AUTO-${String(existingProjects.length + 1).padStart(3, '0')}`;
  const targetDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const [project] = await db
    .insert(projects)
    .values({
      organizationId: actor.organizationId,
      officeId: actor.officeId,
      code: projCode,
      name: (plan.projectName || `Proyek ${cmdCode}`).slice(0, 120),
      summary: (plan.planSummary || cleanCommand).slice(0, 400),
      status: 'Berjalan',
      ownerMemberId: actor.effectiveMemberId,
      departmentScope: plan.departmentScope || 'Lintas Divisi',
      targetDate,
    })
    .returning();

  const slug = `auto-${cmdCode.toLowerCase()}-${Date.now().toString(36)}`;
  const [channel] = await db
    .insert(channels)
    .values({
      organizationId: actor.organizationId,
      officeId: actor.officeId,
      slug,
      name: `Proyek ${cmdCode}: ${project.name.slice(0, 42)}`,
      channelType: 'project',
      projectId: project.id,
      department: project.departmentScope,
      description: `Channel koordinasi manusia & agen AI otonom untuk ${cmdCode} (${project.code}).`,
      isPrivate: false,
    })
    .returning();

  const orgMembers = await db
    .select({
      id: memberships.id,
      isOwner: memberships.isOwner,
      permissionsJson: memberships.permissionsJson,
    })
    .from(memberships)
    .where(eq(memberships.organizationId, actor.organizationId));

  for (const m of orgMembers) {
    const perms = new Set(safeJsonArray(m.permissionsJson));
    if (!m.isOwner && !perms.has('chat:read')) continue;
    await db.insert(channelMembers).values({
      organizationId: actor.organizationId,
      channelId: channel.id,
      memberId: m.id,
      canWrite: m.isOwner || perms.has('chat:write'),
    });
  }

  const maxBudget = Number.isFinite(input.maxBudgetUsd) && (input.maxBudgetUsd ?? 0) > 0
    ? Number(input.maxBudgetUsd).toFixed(6)
    : '0.500000';

  const [command] = await db
    .insert(autonomousCommands)
    .values({
      organizationId: actor.organizationId,
      officeId: actor.officeId,
      projectId: project.id,
      channelId: channel.id,
      code: cmdCode,
      idempotencyKey,
      commandText: cleanCommand,
      objective: plan.objective || cleanCommand,
      priority,
      status: 'RUNNING',
      acceptanceCriteriaJson: JSON.stringify(plan.acceptanceCriteria ?? []),
      planSummary: plan.planSummary || '',
      maxBudgetUsd: maxBudget,
      maxSteps: 16,
      createdByMemberId: actor.effectiveMemberId,
      createdByName: actor.effectiveName,
    })
    .returning();

  // Dynamic skill + permission + workload agent routing
  const createdTaskIds: number[] = [];
  const assignedSummaryLines: string[] = [];

  for (let i = 0; i < rawTasks.length; i++) {
    const t = rawTasks[i];
    const routedAgent = selectBestAgentDynamically(
      specialistAgents,
      workloadMap,
      t.requiredSkills ?? [],
      t.departmentHint ?? '',
      t.preferredAgentId ?? null,
    );

    if (routedAgent) {
      workloadMap.set(routedAgent.id, (workloadMap.get(routedAgent.id) ?? 0) + 1);
    }

    const depTaskIds = (t.dependsOnIndex ?? [])
      .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < i)
      .map((idx) => createdTaskIds[idx])
      .filter((id): id is number => typeof id === 'number');

    const taskCode = `TSK-${command.id}-${String(i + 1).padStart(2, '0')}`;
    const levelInfo = classifyAutonomyLevel(`${t.title} ${t.instructions} ${t.expectedOutput}`);
    const effectiveLevel = t.requiresApproval ? 3 : levelInfo.level;

    const [createdTask] = await db
      .insert(autonomousTasks)
      .values({
        organizationId: actor.organizationId,
        commandId: command.id,
        projectId: project.id,
        channelId: channel.id,
        code: taskCode,
        idempotencyKey: `${idempotencyKey}-task-${i + 1}`,
        title: t.title.slice(0, 140),
        description: t.description,
        instructions: t.instructions,
        acceptanceCriteria: t.acceptanceCriteria,
        expectedOutput: t.expectedOutput,
        assignedAgentId: routedAgent?.id ?? null,
        dependsOnTaskIdsJson: JSON.stringify(depTaskIds),
        status: 'PENDING',
        priority,
        priorityScore: priorityToScore(priority),
        autonomyLevel: effectiveLevel,
        requiresApproval: effectiveLevel === 3,
        maxRetries: 2,
        delegationDepth: 0,
        timeoutMs: 90_000,
        deadlineAt: new Date(Date.now() + (i + 1) * 60 * 60 * 1000),
      })
      .returning();

    createdTaskIds.push(createdTask.id);

    await transitionTaskStatus({
      organizationId: actor.organizationId,
      taskId: createdTask.id,
      toStatus: 'ASSIGNED',
      reason: `Dynamic Router menugaskan ke ${routedAgent?.name ?? 'Agen Spesialis'} (Otonomi Level ${effectiveLevel}, skills: ${(t.requiredSkills ?? []).join(', ') || t.departmentHint}).`,
      actorType: 'coordinator',
      actorName: 'AI Chief Coordinator',
    });

    assignedSummaryLines.push(
      `${i + 1}. **[${taskCode}] ${t.title}** (Level ${effectiveLevel}) → @${routedAgent?.name ?? 'Agen AI'}`,
    );
  }

  await postAgentChatMessage({
    organizationId: actor.organizationId,
    channelId: channel.id,
    projectId: project.id,
    senderAgentId: coordAgent?.id ?? null,
    senderName: 'AI Chief Coordinator',
    senderRoleLabel: 'Autonomous Supervisor',
    messageType: 'system',
    content: `🚀 **Proyek Otonom [${cmdCode}] Dibuat & Tim Ditugaskan oleh Owner (${actor.effectiveName})**\n\n• **Tujuan**: ${command.objective}\n• **Prioritas**: ${priority} · **Batas Biaya**: $${maxBudget}\n• **Execution Plan**: ${command.planSummary}\n\n**Pembagian Tugas (Dynamic Agent Routing):**\n${assignedSummaryLines.join('\n')}\n\nSupervision Engine aktif memantau, memverifikasi, dan melaporkan penyelesaian ke Owner.`,
  });

  await indexMemoryEmbedding({
    organizationId: actor.organizationId,
    entityType: 'owner_command',
    entityId: command.id,
    code: cmdCode,
    title: `Perintah Owner: ${project.name}`,
    contentText: `Perintah: ${cleanCommand}\nTujuan: ${command.objective}\nRencana: ${command.planSummary}\nKriteria: ${(plan.acceptanceCriteria ?? []).join('; ')}`,
    accessScope: 'office_pusat',
    verificationStatus: 'verified',
    sourceRef: `Owner Command ${cmdCode}`,
    ownerName: actor.effectiveName,
  });

  await recordActivity({
    organizationId: actor.organizationId,
    projectId: project.id,
    eventType: 'autonomous_command_started',
    title: `Proyek Otonom ${cmdCode}: ${project.name}`,
    summary: `${rawTasks.length} tugas multi-agen telah dirutekan secara dinamis dan dijalankan otomatis.`,
    actorName: actor.effectiveName,
    sourceType: 'autonomous_command',
    sourceId: command.id,
    sourceLabel: cmdCode,
  });

  await recordAudit({
    organizationId: actor.organizationId,
    category: 'autonomous_command',
    action: 'command_submitted',
    actorName: actor.effectiveName,
    actorRole: 'Owner',
    targetType: 'autonomous_command',
    targetLabel: `${cmdCode} — ${project.name}`,
    detail: `Membuat ${rawTasks.length} tugas otonom pada proyek ${project.code} (maxBudget $${maxBudget}).`,
  });

  broadcastToOrganization(actor.organizationId, {
    type: 'project:updated',
    payload: { projectId: project.id, code: project.code },
  });
  broadcastToOrganization(actor.organizationId, {
    type: 'autonomous:command_updated',
    payload: { commandId: command.id, code: cmdCode, status: 'RUNNING' },
  });

  triggerSupervisionSoon();
  return { command, deduplicated: false };
}
