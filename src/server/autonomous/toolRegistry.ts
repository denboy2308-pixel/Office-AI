import { Type, type FunctionDeclaration } from '@google/genai';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agentProfiles,
  aiUsageLogs,
  autonomousAgentRuns,
  autonomousCommands,
  autonomousTasks,
  channelMembers,
  channels,
  documents,
  issues,
  jobRoles,
  memberships,
  offices,
  organizations,
  projectTasks,
  projects,
  toolExecutions,
} from '../../db/schema.ts';
import { safeJsonArray } from '../../middleware/auth.ts';
import type {
  ToolCategory,
  ToolPermissionLevel,
  ToolRegistryItem,
} from '../../shared/types.ts';
import { broadcastToOrganization } from '../realtime.ts';
import { recordActivity, recordAudit } from './auditService.ts';
import { postAgentChatMessage } from './collaborationService.ts';
import { indexMemoryEmbedding, searchMemoryContextForAgent } from './knowledgeService.ts';

export type CanonicalAgentRoleKey =
  | 'CHIEF_OF_STAFF'
  | 'MARKETING'
  | 'FINANCE'
  | 'OPERATIONS'
  | 'HR'
  | 'TECHNOLOGY'
  | 'QA'
  | 'RESEARCH'
  | 'DESIGN';

export interface ToolExecutionContext {
  organizationId: number;
  officeId: number;
  commandId: number | null;
  taskId: number | null;
  runId: number | null;
  projectId: number | null;
  channelId: number | null;
  agent: typeof agentProfiles.$inferSelect;
  signal: AbortSignal;
  approvalId?: number | null;
  approvedByOwner?: string | null;
}

export interface ToolExecutionHandlerResult {
  summary: string;
  data: Record<string, unknown>;
  verifiedArtifactRef?: string | null;
}

export interface RegisteredToolDefinition {
  name: string;
  displayName: string;
  description: string;
  category: ToolCategory;
  permissionLevel: ToolPermissionLevel;
  allowedRoleKeys: CanonicalAgentRoleKey[];
  allowedDepartments: string[];
  defaultMaxCallsPerTask: number;
  timeoutMs: number;
  retryable: boolean;
  geminiParameters: FunctionDeclaration['parameters'];
  validateInput: (raw: Record<string, unknown>) => { ok: true; args: Record<string, unknown> } | { ok: false; error: string };
  execute: (args: Record<string, unknown>, ctx: ToolExecutionContext) => Promise<ToolExecutionHandlerResult>;
}

const SENSITIVE_KEY_PATTERN = /pass(word|code)?|token|secret|api[-_]?key|authorization|credential|cookie/i;

export function redactSensitiveValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > 1500 ? `${value.slice(0, 1500)}…` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => redactSensitiveValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : redactSensitiveValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function safeStringifyRedacted(value: unknown, maxChars = 4000): string {
  try {
    const s = JSON.stringify(redactSensitiveValue(value));
    return s.length > maxChars ? `${s.slice(0, maxChars - 3)}...` : s;
  } catch {
    return '{}';
  }
}

export function resolveAgentRoleKey(agent: {
  code: string;
  department: string;
  roleTitle: string;
}): CanonicalAgentRoleKey {
  const code = (agent.code || '').toUpperCase();
  const combined = `${agent.code} ${agent.department} ${agent.roleTitle}`.toLowerCase();

  if (code === 'AGT-COORD' || /chief|coordinator|eksekutif/.test(combined)) return 'CHIEF_OF_STAFF';
  if (code === 'AGT-QA' || /\bqa\b|quality assurance|validasi/.test(combined)) return 'QA';
  if (code === 'AGT-HR' || /\bhr\b|\bsdm\b|human resource/.test(combined)) return 'HR';
  if (code === 'AGT-FINANCE' || /keuangan|finance|anggaran|budget/.test(combined)) return 'FINANCE';
  if (code === 'AGT-MARKETING' || /marketing|pemasaran|growth|kampanye/.test(combined)) return 'MARKETING';
  if (code === 'AGT-DEV' || /teknologi|engineering|developer|architect|sistem/.test(combined)) return 'TECHNOLOGY';
  if (code === 'AGT-RESEARCH' || /riset|research|intelijen|strategi/.test(combined)) return 'RESEARCH';
  if (code === 'AGT-DESIGN' || /desain|design|kreatif|ux/.test(combined)) return 'DESIGN';
  return 'OPERATIONS';
}

function asNonEmptyString(val: unknown, field: string, maxLen = 2000): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof val !== 'string' || !val.trim()) {
    return { ok: false, error: `Parameter '${field}' wajib berupa teks non-kosong.` };
  }
  return { ok: true, value: val.trim().slice(0, maxLen) };
}

function asOptionalString(val: unknown, maxLen = 2000): string | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function asOptionalInt(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) return undefined;
  return n;
}

const ALL_ROLES: CanonicalAgentRoleKey[] = [
  'CHIEF_OF_STAFF',
  'MARKETING',
  'FINANCE',
  'OPERATIONS',
  'HR',
  'TECHNOLOGY',
  'QA',
  'RESEARCH',
  'DESIGN',
];

function buildRegisteredTools(): RegisteredToolDefinition[] {
  return [
    // =========================================================================
    // LEVEL 1 — READ TOOLS (Real PostgreSQL reads with strict access isolation)
    // =========================================================================
    {
      name: 'read_company_overview',
      displayName: 'Baca Ringkasan Perusahaan & KPI',
      description:
        'Membaca ringkasan nyata organisasi, proyek aktif, status agen AI, isu terbuka, dan statistik antrean kerja dari database PostgreSQL.',
      category: 'READ',
      permissionLevel: 1,
      allowedRoleKeys: ALL_ROLES,
      allowedDepartments: ['Semua Departemen'],
      defaultMaxCallsPerTask: 3,
      timeoutMs: 10_000,
      retryable: true,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          purpose: { type: Type.STRING, description: 'Tujuan membaca ringkasan perusahaan.' },
        },
        required: ['purpose'],
      },
      validateInput: (raw) => {
        const purpose = asNonEmptyString(raw['purpose'] ?? 'Analisis ringkasan organisasi', 'purpose', 300);
        if (!purpose.ok) return purpose;
        return { ok: true, args: { purpose: purpose.value } };
      },
      execute: async (_args, ctx) => {
        const [org] = await db
          .select({ id: organizations.id, name: organizations.name, industry: organizations.industry })
          .from(organizations)
          .where(eq(organizations.id, ctx.organizationId));

        const projRows = await db
          .select({ id: projects.id, code: projects.code, name: projects.name, status: projects.status, departmentScope: projects.departmentScope })
          .from(projects)
          .where(eq(projects.organizationId, ctx.organizationId))
          .orderBy(desc(projects.updatedAt))
          .limit(12);

        const openIssueRows = await db
          .select({ id: issues.id, code: issues.code, title: issues.title, severity: issues.severity, status: issues.status })
          .from(issues)
          .where(and(eq(issues.organizationId, ctx.organizationId), or(eq(issues.status, 'Baru'), eq(issues.status, 'Ditangani'))))
          .limit(10);

        const agentRows = await db
          .select({
            id: agentProfiles.id,
            code: agentProfiles.code,
            name: agentProfiles.name,
            department: agentProfiles.department,
            liveState: agentProfiles.liveState,
            tasksCompletedCount: agentProfiles.tasksCompletedCount,
          })
          .from(agentProfiles)
          .where(eq(agentProfiles.organizationId, ctx.organizationId));

        return {
          summary: `Ringkasan organisasi ${org?.name ?? 'Office AI'}: ${projRows.length} proyek, ${openIssueRows.length} isu terbuka, ${agentRows.length} agen AI terdaftar.`,
          data: {
            organization: org ?? null,
            projects: projRows,
            openIssues: openIssueRows,
            agents: agentRows,
          },
          verifiedArtifactRef: `ORG-${ctx.organizationId}`,
        };
      },
    },
    {
      name: 'search_company_documents',
      displayName: 'Cari Dokumen Perusahaan Berizin',
      description:
        'Mencari dokumen kerja nyata di tabel documents berdasarkan kata kunci/kategori dengan menegakkan isolasi akses departemen & HR.',
      category: 'READ',
      permissionLevel: 1,
      allowedRoleKeys: ALL_ROLES,
      allowedDepartments: ['Semua Departemen'],
      defaultMaxCallsPerTask: 4,
      timeoutMs: 10_000,
      retryable: true,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          query: { type: Type.STRING, description: 'Kata kunci pencarian judul, kategori, atau isi dokumen.' },
          limit: { type: Type.INTEGER, description: 'Jumlah maksimum hasil (1-10).' },
          purpose: { type: Type.STRING, description: 'Tujuan pencarian dokumen.' },
        },
        required: ['query'],
      },
      validateInput: (raw) => {
        const q = asNonEmptyString(raw['query'], 'query', 200);
        if (!q.ok) return q;
        const limit = Math.min(10, Math.max(1, asOptionalInt(raw['limit']) ?? 6));
        return {
          ok: true,
          args: { query: q.value, limit, purpose: asOptionalString(raw['purpose'], 300) ?? `Cari dokumen: ${q.value}` },
        };
      },
      execute: async (args, ctx) => {
        const query = String(args['query']);
        const limit = Number(args['limit'] ?? 6);
        const roleKey = resolveAgentRoleKey(ctx.agent);
        const pattern = `%${query}%`;

        const rows = await db
          .select({
            id: documents.id,
            code: documents.code,
            title: documents.title,
            category: documents.category,
            summary: documents.summary,
            contentText: documents.contentText,
            accessLevel: documents.accessLevel,
            allowedDepartmentsJson: documents.allowedDepartmentsJson,
            projectId: documents.projectId,
            versionLabel: documents.versionLabel,
          })
          .from(documents)
          .where(
            and(
              eq(documents.organizationId, ctx.organizationId),
              or(
                ilike(documents.title, pattern),
                ilike(documents.summary, pattern),
                ilike(documents.category, pattern),
                ilike(documents.contentText, pattern),
              ),
            ),
          )
          .orderBy(desc(documents.updatedAt))
          .limit(20);

        const filtered = rows
          .filter((doc) => {
            const access = (doc.accessLevel || '').toLowerCase();
            if (access === 'owner_only') return false;
            if (access === 'hr_scoped') return roleKey === 'HR' || roleKey === 'CHIEF_OF_STAFF';
            if (access === 'project_scoped' && doc.projectId && ctx.projectId && doc.projectId !== ctx.projectId) {
              return roleKey === 'CHIEF_OF_STAFF';
            }
            return true;
          })
          .slice(0, limit)
          .map((d) => ({
            id: d.id,
            code: d.code,
            title: d.title,
            category: d.category,
            summary: d.summary,
            excerpt: d.contentText.slice(0, 500),
            versionLabel: d.versionLabel,
          }));

        return {
          summary: `Ditemukan ${filtered.length} dokumen berizin untuk kata kunci "${query}".`,
          data: { query, count: filtered.length, documents: filtered },
          verifiedArtifactRef: filtered[0]?.code ?? null,
        };
      },
    },
    {
      name: 'read_project_history',
      displayName: 'Baca Histori Proyek & Tugas Kanban',
      description:
        'Membaca detail proyek nyata, daftar tugas Kanban (project_tasks), tugas otonom terkait, dan isu proyek dari PostgreSQL.',
      category: 'READ',
      permissionLevel: 1,
      allowedRoleKeys: ['CHIEF_OF_STAFF', 'MARKETING', 'FINANCE', 'OPERATIONS', 'TECHNOLOGY', 'QA', 'RESEARCH', 'DESIGN'],
      allowedDepartments: ['Eksekutif', 'Marketing', 'Keuangan', 'Operasional', 'Teknologi', 'QA', 'Riset', 'Desain'],
      defaultMaxCallsPerTask: 3,
      timeoutMs: 10_000,
      retryable: true,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          projectId: { type: Type.INTEGER, description: 'ID proyek (opsional; default proyek aktif tugas ini).' },
          purpose: { type: Type.STRING, description: 'Tujuan membaca histori proyek.' },
        },
      },
      validateInput: (raw) => ({
        ok: true,
        args: {
          projectId: asOptionalInt(raw['projectId']),
          purpose: asOptionalString(raw['purpose'], 300) ?? 'Membaca histori proyek',
        },
      }),
      execute: async (args, ctx) => {
        const targetProjectId = (args['projectId'] as number | undefined) ?? ctx.projectId;
        const projQuery = targetProjectId
          ? and(eq(projects.organizationId, ctx.organizationId), eq(projects.id, targetProjectId))
          : eq(projects.organizationId, ctx.organizationId);

        const [project] = await db.select().from(projects).where(projQuery).orderBy(desc(projects.updatedAt)).limit(1);
        if (!project) {
          return {
            summary: 'Proyek tidak ditemukan pada organisasi ini.',
            data: { project: null, kanbanTasks: [], issues: [] },
          };
        }

        const kanbanRows = await db
          .select({
            id: projectTasks.id,
            code: projectTasks.code,
            title: projectTasks.title,
            status: projectTasks.status,
            priority: projectTasks.priority,
            department: projectTasks.department,
          })
          .from(projectTasks)
          .where(and(eq(projectTasks.organizationId, ctx.organizationId), eq(projectTasks.projectId, project.id)))
          .orderBy(desc(projectTasks.updatedAt))
          .limit(20);

        const issueRows = await db
          .select({
            id: issues.id,
            code: issues.code,
            title: issues.title,
            severity: issues.severity,
            status: issues.status,
          })
          .from(issues)
          .where(and(eq(issues.organizationId, ctx.organizationId), eq(issues.projectId, project.id)))
          .orderBy(desc(issues.updatedAt))
          .limit(12);

        return {
          summary: `Proyek [${project.code}] ${project.name} (${project.status}): ${kanbanRows.length} tugas Kanban, ${issueRows.length} isu tercatat.`,
          data: {
            project: {
              id: project.id,
              code: project.code,
              name: project.name,
              status: project.status,
              summary: project.summary,
              targetDate: project.targetDate,
            },
            kanbanTasks: kanbanRows,
            issues: issueRows,
          },
          verifiedArtifactRef: project.code,
        };
      },
    },
    {
      name: 'search_neural_memory',
      displayName: 'Cari Memori Neural Network Organisasi',
      description:
        'Mencari pengetahuan jangka panjang organisasi di Neural Network dengan isolasi izin ketat per departemen & proyek.',
      category: 'READ',
      permissionLevel: 1,
      allowedRoleKeys: ALL_ROLES,
      allowedDepartments: ['Semua Departemen'],
      defaultMaxCallsPerTask: 3,
      timeoutMs: 10_000,
      retryable: true,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          query: { type: Type.STRING, description: 'Topik atau pertanyaan untuk pencarian memori Neural Network.' },
          limit: { type: Type.INTEGER, description: 'Jumlah maksimum hasil (1-8).' },
        },
        required: ['query'],
      },
      validateInput: (raw) => {
        const q = asNonEmptyString(raw['query'], 'query', 300);
        if (!q.ok) return q;
        return { ok: true, args: { query: q.value, limit: Math.min(8, Math.max(1, asOptionalInt(raw['limit']) ?? 5)) } };
      },
      execute: async (args, ctx) => {
        const query = String(args['query']);
        const limit = Number(args['limit'] ?? 5);
        const results = await searchMemoryContextForAgent(
          ctx.organizationId,
          query,
          {
            agentCode: ctx.agent.code,
            department: ctx.agent.department,
            dataPermissions: safeJsonArray(ctx.agent.dataPermissionsJson),
            projectId: ctx.projectId,
          },
          limit,
        );
        return {
          summary: `Ditemukan ${results.length} simpul memori berizin untuk "${query}".`,
          data: { query, count: results.length, memories: results },
          verifiedArtifactRef: results[0]?.code ?? null,
        };
      },
    },
    {
      name: 'read_financial_metrics',
      displayName: 'Baca Data Keuangan & Anggaran AI/Proyek',
      description:
        'Khusus Departemen Keuangan & Chief of Staff: membaca realisasi biaya AI, pagu anggaran perintah otonom, dan dokumen finansial perusahaan untuk analisis anggaran & efisiensi.',
      category: 'READ',
      permissionLevel: 1,
      allowedRoleKeys: ['FINANCE', 'CHIEF_OF_STAFF'],
      allowedDepartments: ['Keuangan & Kepatuhan', 'Eksekutif & Koordinasi'],
      defaultMaxCallsPerTask: 3,
      timeoutMs: 10_000,
      retryable: true,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          purpose: { type: Type.STRING, description: 'Tujuan analisis keuangan/anggaran.' },
        },
        required: ['purpose'],
      },
      validateInput: (raw) => {
        const purpose = asNonEmptyString(raw['purpose'] ?? 'Analisis anggaran operasional', 'purpose', 300);
        if (!purpose.ok) return purpose;
        return { ok: true, args: { purpose: purpose.value } };
      },
      execute: async (_args, ctx) => {
        const cmdBudgets = await db
          .select({
            id: autonomousCommands.id,
            code: autonomousCommands.code,
            objective: autonomousCommands.objective,
            maxBudgetUsd: autonomousCommands.maxBudgetUsd,
            spentCostUsd: autonomousCommands.spentCostUsd,
            status: autonomousCommands.status,
          })
          .from(autonomousCommands)
          .where(eq(autonomousCommands.organizationId, ctx.organizationId))
          .orderBy(desc(autonomousCommands.createdAt))
          .limit(15);

        const [aiTotals] = await db
          .select({
            calls: sql<number>`count(*)::int`,
            totalTokens: sql<number>`COALESCE(SUM(${aiUsageLogs.totalTokens}), 0)::int`,
            totalCostUsd: sql<string>`COALESCE(SUM(COALESCE(NULLIF(${aiUsageLogs.estimatedCostUsd}, ''), '0')::numeric), 0)::text`,
          })
          .from(aiUsageLogs)
          .where(eq(aiUsageLogs.organizationId, ctx.organizationId));

        const finDocs = await db
          .select({ id: documents.id, code: documents.code, title: documents.title, summary: documents.summary })
          .from(documents)
          .where(
            and(
              eq(documents.organizationId, ctx.organizationId),
              or(
                ilike(documents.category, '%keuangan%'),
                ilike(documents.category, '%anggaran%'),
                ilike(documents.title, '%anggaran%'),
                ilike(documents.title, '%biaya%'),
                ilike(documents.title, '%rab%'),
              ),
            ),
          )
          .limit(8);

        const totalBudgetAllocated = cmdBudgets.reduce((s, c) => s + (Number(c.maxBudgetUsd) || 0), 0);
        const totalSpent = cmdBudgets.reduce((s, c) => s + (Number(c.spentCostUsd) || 0), 0);
        const utilizationPct = totalBudgetAllocated > 0 ? Number(((totalSpent / totalBudgetAllocated) * 100).toFixed(2)) : 0;

        return {
          summary: `Realisasi biaya AI $${Number(aiTotals?.totalCostUsd ?? 0).toFixed(6)} (${aiTotals?.totalTokens ?? 0} token, ${aiTotals?.calls ?? 0} panggilan), utilisasi anggaran perintah ${utilizationPct}%, ${finDocs.length} dokumen finansial.`,
          data: {
            totalAiCalls: aiTotals?.calls ?? 0,
            totalAiTokens: aiTotals?.totalTokens ?? 0,
            totalAiCostUsd: Number(aiTotals?.totalCostUsd ?? 0),
            totalCommandBudgetUsd: Number(totalBudgetAllocated.toFixed(6)),
            totalCommandSpentUsd: Number(totalSpent.toFixed(6)),
            budgetUtilizationPct: utilizationPct,
            commandBudgets: cmdBudgets,
            financialDocuments: finDocs,
          },
          verifiedArtifactRef: `FIN-METRICS-${ctx.organizationId}`,
        };
      },
    },
    {
      name: 'read_hr_workforce_data',
      displayName: 'Baca Data SDM & Beban Kerja Karyawan',
      description:
        'Khusus Departemen HR & Chief of Staff: membaca data anggota organisasi, jabatan, distribusi beban tugas karyawan (non-sensitif), dan dokumen HR berizin.',
      category: 'READ',
      permissionLevel: 1,
      allowedRoleKeys: ['HR', 'CHIEF_OF_STAFF'],
      allowedDepartments: ['HR / SDM', 'Eksekutif & Koordinasi'],
      defaultMaxCallsPerTask: 3,
      timeoutMs: 10_000,
      retryable: true,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          purpose: { type: Type.STRING, description: 'Tujuan membaca data SDM & produktivitas.' },
        },
        required: ['purpose'],
      },
      validateInput: (raw) => {
        const purpose = asNonEmptyString(raw['purpose'] ?? 'Analisis beban kerja dan SDM', 'purpose', 300);
        if (!purpose.ok) return purpose;
        return { ok: true, args: { purpose: purpose.value } };
      },
      execute: async (_args, ctx) => {
        const memberRows = await db
          .select({
            id: memberships.id,
            fullName: memberships.fullName,
            officeZone: memberships.officeZone,
            currentActivity: memberships.currentActivity,
            jobRoleName: jobRoles.name,
            department: jobRoles.department,
          })
          .from(memberships)
          .innerJoin(jobRoles, eq(memberships.jobRoleId, jobRoles.id))
          .where(eq(memberships.organizationId, ctx.organizationId));

        const tasksByMember = await db
          .select({
            assigneeMemberId: projectTasks.assigneeMemberId,
            status: projectTasks.status,
          })
          .from(projectTasks)
          .where(eq(projectTasks.organizationId, ctx.organizationId));

        const workload = memberRows.map((m) => {
          const assigned = tasksByMember.filter((t) => t.assigneeMemberId === m.id);
          return {
            memberId: m.id,
            fullName: m.fullName,
            role: m.jobRoleName,
            department: m.department,
            activeTasks: assigned.filter((t) => t.status !== 'Selesai').length,
            completedTasks: assigned.filter((t) => t.status === 'Selesai').length,
          };
        });

        return {
          summary: `Data SDM terverifikasi: ${memberRows.length} karyawan aktif di Office Pusat beserta distribusi tugas operasional.`,
          data: {
            employeeCount: memberRows.length,
            workforceDistribution: workload,
          },
          verifiedArtifactRef: `HR-WORKFORCE-${ctx.organizationId}`,
        };
      },
    },
    {
      name: 'read_system_diagnostics',
      displayName: 'Diagnosis Kesehatan Sistem & Workforce Engine',
      description:
        'Khusus Teknologi, QA, Operasional & Chief of Staff: membaca kesehatan antrean tugas otonom, tingkat kegagalan/timeout agent runs, DLQ (BLOCKED), dan isu teknis terbuka.',
      category: 'READ',
      permissionLevel: 1,
      allowedRoleKeys: ['TECHNOLOGY', 'QA', 'OPERATIONS', 'CHIEF_OF_STAFF'],
      allowedDepartments: ['Teknologi & Engineering', 'QA', 'Operasional', 'Eksekutif & Koordinasi'],
      defaultMaxCallsPerTask: 3,
      timeoutMs: 10_000,
      retryable: true,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          purpose: { type: Type.STRING, description: 'Tujuan pemeriksaan diagnostik sistem.' },
        },
      },
      validateInput: (raw) => ({
        ok: true,
        args: { purpose: asOptionalString(raw['purpose'], 300) ?? 'Diagnostik sistem operasional' },
      }),
      execute: async (_args, ctx) => {
        const recentTasks = await db
          .select({
            id: autonomousTasks.id,
            code: autonomousTasks.code,
            status: autonomousTasks.status,
            retryCount: autonomousTasks.retryCount,
            lastError: autonomousTasks.lastError,
            deadLetterReason: autonomousTasks.deadLetterReason,
          })
          .from(autonomousTasks)
          .where(eq(autonomousTasks.organizationId, ctx.organizationId))
          .orderBy(desc(autonomousTasks.updatedAt))
          .limit(25);

        const recentRuns = await db
          .select({
            id: autonomousAgentRuns.id,
            agentName: autonomousAgentRuns.agentName,
            status: autonomousAgentRuns.status,
            durationMs: autonomousAgentRuns.durationMs,
            errorText: autonomousAgentRuns.errorText,
          })
          .from(autonomousAgentRuns)
          .where(eq(autonomousAgentRuns.organizationId, ctx.organizationId))
          .orderBy(desc(autonomousAgentRuns.createdAt))
          .limit(20);

        const recentToolFails = await db
          .select({
            id: toolExecutions.id,
            toolName: toolExecutions.toolName,
            status: toolExecutions.status,
            errorText: toolExecutions.errorText,
          })
          .from(toolExecutions)
          .where(
            and(
              eq(toolExecutions.organizationId, ctx.organizationId),
              inArray(toolExecutions.status, ['FAILED', 'TIMEOUT', 'DENIED']),
            ),
          )
          .orderBy(desc(toolExecutions.createdAt))
          .limit(10);

        const blocked = recentTasks.filter((t) => t.status === 'BLOCKED').length;
        const failed = recentTasks.filter((t) => t.status === 'FAILED').length;
        const avgRunMs =
          recentRuns.length > 0
            ? Math.round(recentRuns.reduce((s, r) => s + (r.durationMs || 0), 0) / recentRuns.length)
            : 0;

        return {
          summary: `Diagnostik sistem: ${recentTasks.length} tugas terakhir (${blocked} BLOCKED/DLQ, ${failed} FAILED), rata-rata durasi run ${avgRunMs}ms, ${recentToolFails.length} kegagalan tool terbaru.`,
          data: {
            blockedCount: blocked,
            failedTaskCount: failed,
            avgAgentRunMs: avgRunMs,
            recentBlockedOrFailedTasks: recentTasks.filter((t) => t.status === 'BLOCKED' || t.status === 'FAILED').slice(0, 8),
            recentToolFailures: recentToolFails,
          },
          verifiedArtifactRef: `DIAG-${ctx.organizationId}`,
        };
      },
    },
    {
      name: 'inspect_task_deliverables',
      displayName: 'Inspeksi Kelengkapan Deliverable & Bukti Kerja',
      description:
        'Khusus QA, Chief of Staff & Operasional: memeriksa kelengkapan output tugas otonom, dokumen deliverable terkait, dan log eksekusi tool nyata sebelum keputusan review.',
      category: 'READ',
      permissionLevel: 1,
      allowedRoleKeys: ['QA', 'CHIEF_OF_STAFF', 'OPERATIONS'],
      allowedDepartments: ['QA', 'Eksekutif & Koordinasi', 'Operasional'],
      defaultMaxCallsPerTask: 4,
      timeoutMs: 10_000,
      retryable: true,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          commandId: { type: Type.INTEGER, description: 'ID perintah otonom (opsional; default perintah aktif).' },
          taskId: { type: Type.INTEGER, description: 'ID tugas otonom spesifik yang ingin diperiksa (opsional).' },
        },
      },
      validateInput: (raw) => ({
        ok: true,
        args: {
          commandId: asOptionalInt(raw['commandId']),
          taskId: asOptionalInt(raw['taskId']),
        },
      }),
      execute: async (args, ctx) => {
        const targetTaskId = args['taskId'] as number | undefined;
        const targetCommandId = (args['commandId'] as number | undefined) ?? ctx.commandId;

        const taskFilter = targetTaskId
          ? and(eq(autonomousTasks.organizationId, ctx.organizationId), eq(autonomousTasks.id, targetTaskId))
          : targetCommandId
            ? and(eq(autonomousTasks.organizationId, ctx.organizationId), eq(autonomousTasks.commandId, targetCommandId))
            : eq(autonomousTasks.organizationId, ctx.organizationId);

        const inspectedTasks = await db
          .select({
            id: autonomousTasks.id,
            code: autonomousTasks.code,
            title: autonomousTasks.title,
            status: autonomousTasks.status,
            acceptanceCriteria: autonomousTasks.acceptanceCriteria,
            outputText: autonomousTasks.outputText,
            outputArtifactsJson: autonomousTasks.outputArtifactsJson,
            verifiedByCoordinator: autonomousTasks.verifiedByCoordinator,
          })
          .from(autonomousTasks)
          .where(taskFilter)
          .orderBy(desc(autonomousTasks.updatedAt))
          .limit(12);

        const taskIds = inspectedTasks.map((t) => t.id);
        const toolLogs =
          taskIds.length > 0
            ? await db
                .select({
                  taskId: toolExecutions.taskId,
                  toolName: toolExecutions.toolName,
                  status: toolExecutions.status,
                  verifiedArtifactRef: toolExecutions.verifiedArtifactRef,
                })
                .from(toolExecutions)
                .where(inArray(toolExecutions.taskId, taskIds))
            : [];

        return {
          summary: `Inspeksi QA terhadap ${inspectedTasks.length} tugas dengan ${toolLogs.length} bukti eksekusi tool.`,
          data: {
            tasks: inspectedTasks.map((t) => ({
              id: t.id,
              code: t.code,
              title: t.title,
              status: t.status,
              acceptanceCriteria: t.acceptanceCriteria,
              hasDeliverable: Boolean(t.outputText && t.outputText.trim().length > 20),
              deliverableExcerpt: (t.outputText ?? '').slice(0, 400),
              verifiedByCoordinator: t.verifiedByCoordinator,
              toolCalls: toolLogs.filter((l) => l.taskId === t.id),
            })),
          },
          verifiedArtifactRef: inspectedTasks[0]?.code ?? null,
        };
      },
    },

    // =========================================================================
    // LEVEL 2 — INTERNAL WRITE TOOLS (Real PostgreSQL writes + audit & events)
    // =========================================================================
    {
      name: 'create_internal_document',
      displayName: 'Buat & Simpan Dokumen Kerja Internal',
      description:
        'Membuat dokumen nyata di database (SOP, strategi pemasaran, materi promosi, laporan keuangan, dokumentasi teknis, laporan kinerja SDM, atau laporan riset) dan mengindeksnya ke Neural Network.',
      category: 'INTERNAL_WRITE',
      permissionLevel: 2,
      allowedRoleKeys: ALL_ROLES,
      allowedDepartments: ['Semua Departemen'],
      defaultMaxCallsPerTask: 3,
      timeoutMs: 12_000,
      retryable: false,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Judul dokumen kerja yang jelas dan spesifik.' },
          category: {
            type: Type.STRING,
            description: 'Kategori dokumen (mis. Strategi Pemasaran, Laporan Keuangan, SOP Operasional, Dokumentasi Teknis, Laporan SDM, Laporan QA).',
          },
          summary: { type: Type.STRING, description: 'Ringkasan singkat isi dokumen (maks 260 karakter).' },
          contentText: { type: Type.STRING, description: 'Isi lengkap dokumen terstruktur dalam Bahasa Indonesia.' },
          accessLevel: {
            type: Type.STRING,
            description: 'Tingkat akses dokumen: office_pusat atau hr_scoped (khusus HR).',
          },
        },
        required: ['title', 'category', 'summary', 'contentText'],
      },
      validateInput: (raw) => {
        const title = asNonEmptyString(raw['title'], 'title', 140);
        if (!title.ok) return title;
        const category = asNonEmptyString(raw['category'], 'category', 80);
        if (!category.ok) return category;
        const summary = asNonEmptyString(raw['summary'], 'summary', 280);
        if (!summary.ok) return summary;
        const contentText = asNonEmptyString(raw['contentText'], 'contentText', 12000);
        if (!contentText.ok) return contentText;
        const rawAccess = asOptionalString(raw['accessLevel'], 40) ?? 'office_pusat';
        const allowedAccess = ['office_pusat', 'hr_scoped', 'project_scoped'].includes(rawAccess)
          ? rawAccess
          : 'office_pusat';
        return {
          ok: true,
          args: {
            title: title.value,
            category: category.value,
            summary: summary.value,
            contentText: contentText.value,
            accessLevel: allowedAccess,
          },
        };
      },
      execute: async (args, ctx) => {
        const roleKey = resolveAgentRoleKey(ctx.agent);
        const requestedAccess = String(args['accessLevel'] ?? 'office_pusat');
        const effectiveAccess =
          requestedAccess === 'hr_scoped' && roleKey !== 'HR' && roleKey !== 'CHIEF_OF_STAFF'
            ? 'office_pusat'
            : requestedAccess;

        const docCode = `DOC-${ctx.agent.code.replace('AGT-', '')}-${Date.now().toString(36).slice(-5).toUpperCase()}`;
        const [doc] = await db
          .insert(documents)
          .values({
            organizationId: ctx.organizationId,
            officeId: ctx.officeId,
            projectId: ctx.projectId,
            code: docCode,
            title: String(args['title']),
            category: String(args['category']),
            summary: String(args['summary']),
            contentText: String(args['contentText']),
            accessLevel: effectiveAccess,
            allowedDepartmentsJson: JSON.stringify([ctx.agent.department, 'Lintas Divisi']),
            versionLabel: 'v1.0',
          })
          .returning();

        await indexMemoryEmbedding({
          organizationId: ctx.organizationId,
          entityType: 'document',
          entityId: doc.id,
          code: doc.code,
          title: doc.title,
          contentText: `${doc.summary}\n${doc.contentText.slice(0, 1800)}`,
          accessScope: effectiveAccess,
          verificationStatus: 'draft',
          sourceRef: `Tool create_internal_document oleh ${ctx.agent.name}`,
          ownerName: ctx.agent.name,
        });

        await recordActivity({
          organizationId: ctx.organizationId,
          projectId: ctx.projectId,
          eventType: 'document_created',
          title: `${ctx.agent.name} membuat dokumen [${doc.code}]`,
          summary: doc.title,
          actorName: ctx.agent.name,
          sourceType: 'document',
          sourceId: doc.id,
          sourceLabel: doc.code,
        });

        return {
          summary: `Dokumen nyata [${doc.code}] "${doc.title}" tersimpan di database (ID #${doc.id}) dan terindeks di Neural Network.`,
          data: {
            documentId: doc.id,
            code: doc.code,
            title: doc.title,
            category: doc.category,
            accessLevel: doc.accessLevel,
          },
          verifiedArtifactRef: doc.code,
        };
      },
    },
    {
      name: 'create_project_task',
      displayName: 'Buat Tugas Operasional di Papan Kanban',
      description:
        'Membuat kartu tugas nyata pada tabel project_tasks (Kanban Office Pusat) lengkap dengan prioritas dan departemen.',
      category: 'INTERNAL_WRITE',
      permissionLevel: 2,
      allowedRoleKeys: ['CHIEF_OF_STAFF', 'OPERATIONS', 'TECHNOLOGY', 'MARKETING', 'HR', 'QA'],
      allowedDepartments: ['Eksekutif & Koordinasi', 'Operasional', 'Teknologi & Engineering', 'Pemasaran', 'HR / SDM', 'QA'],
      defaultMaxCallsPerTask: 3,
      timeoutMs: 10_000,
      retryable: false,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Judul tugas Kanban.' },
          description: { type: Type.STRING, description: 'Deskripsi langkah kerja tugas.' },
          priority: { type: Type.STRING, description: 'Prioritas: Rendah, Sedang, Tinggi, atau Kritis.' },
          department: { type: Type.STRING, description: 'Departemen penanggung jawab.' },
          projectId: { type: Type.INTEGER, description: 'ID proyek terkait (opsional; default proyek aktif).' },
        },
        required: ['title', 'description'],
      },
      validateInput: (raw) => {
        const title = asNonEmptyString(raw['title'], 'title', 140);
        if (!title.ok) return title;
        const description = asNonEmptyString(raw['description'], 'description', 1200);
        if (!description.ok) return description;
        const prio = asOptionalString(raw['priority'], 20) ?? 'Sedang';
        const validPriority = ['Rendah', 'Sedang', 'Tinggi', 'Kritis'].includes(prio) ? prio : 'Sedang';
        return {
          ok: true,
          args: {
            title: title.value,
            description: description.value,
            priority: validPriority,
            department: asOptionalString(raw['department'], 80),
            projectId: asOptionalInt(raw['projectId']),
          },
        };
      },
      execute: async (args, ctx) => {
        const targetProjectId = (args['projectId'] as number | undefined) ?? ctx.projectId;
        const code = `KBN-${Date.now().toString(36).slice(-5).toUpperCase()}`;
        const [row] = await db
          .insert(projectTasks)
          .values({
            organizationId: ctx.organizationId,
            officeId: ctx.officeId,
            projectId: targetProjectId,
            assignedAgentId: ctx.agent.id,
            code,
            title: String(args['title']),
            description: String(args['description']),
            department: String(args['department'] ?? ctx.agent.department),
            status: 'Baru',
            priority: String(args['priority']),
            createdByName: ctx.agent.name,
          })
          .returning();

        broadcastToOrganization(ctx.organizationId, {
          type: 'task:updated',
          payload: { taskId: row.id, projectId: row.projectId, status: row.status },
        });

        await recordActivity({
          organizationId: ctx.organizationId,
          projectId: row.projectId,
          eventType: 'task_created',
          title: `${ctx.agent.name} membuat tugas Kanban [${row.code}]`,
          summary: row.title,
          actorName: ctx.agent.name,
          sourceType: 'project_task',
          sourceId: row.id,
          sourceLabel: row.code,
        });

        return {
          summary: `Tugas Kanban nyata [${row.code}] "${row.title}" berhasil dibuat (ID #${row.id}, prioritas ${row.priority}).`,
          data: {
            projectTaskId: row.id,
            code: row.code,
            title: row.title,
            status: row.status,
            priority: row.priority,
          },
          verifiedArtifactRef: row.code,
        };
      },
    },
    {
      name: 'update_project_status',
      displayName: 'Perbarui Status Proyek Internal',
      description:
        'Khusus Chief of Staff, Operasional & QA: memperbarui status atau ringkasan hasil proyek internal di tabel projects.',
      category: 'INTERNAL_WRITE',
      permissionLevel: 2,
      allowedRoleKeys: ['CHIEF_OF_STAFF', 'OPERATIONS', 'QA'],
      allowedDepartments: ['Eksekutif & Koordinasi', 'Operasional', 'QA'],
      defaultMaxCallsPerTask: 2,
      timeoutMs: 10_000,
      retryable: false,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          projectId: { type: Type.INTEGER, description: 'ID proyek yang akan diperbarui (default proyek aktif).' },
          status: { type: Type.STRING, description: 'Status baru: Direncanakan, Berjalan, Perlu Tinjauan, atau Selesai.' },
          outcomeSummary: { type: Type.STRING, description: 'Ringkasan progres atau catatan perubahan status.' },
        },
        required: ['status', 'outcomeSummary'],
      },
      validateInput: (raw) => {
        const status = asNonEmptyString(raw['status'], 'status', 40);
        if (!status.ok) return status;
        const allowedStatuses = ['Direncanakan', 'Berjalan', 'Perlu Tinjauan', 'Selesai'];
        if (!allowedStatuses.includes(status.value)) {
          return { ok: false, error: `Status proyek tidak valid. Gunakan: ${allowedStatuses.join(', ')}.` };
        }
        const outcome = asNonEmptyString(raw['outcomeSummary'], 'outcomeSummary', 600);
        if (!outcome.ok) return outcome;
        return {
          ok: true,
          args: {
            projectId: asOptionalInt(raw['projectId']),
            status: status.value,
            outcomeSummary: outcome.value,
          },
        };
      },
      execute: async (args, ctx) => {
        const targetProjectId = (args['projectId'] as number | undefined) ?? ctx.projectId;
        if (!targetProjectId) {
          throw new Error('Tidak ada projectId yang tersedia untuk pembaruan status.');
        }

        const [updated] = await db
          .update(projects)
          .set({
            status: String(args['status']),
            outcomeSummary: String(args['outcomeSummary']),
            updatedAt: new Date(),
          })
          .where(and(eq(projects.id, targetProjectId), eq(projects.organizationId, ctx.organizationId)))
          .returning();

        if (!updated) {
          throw new Error(`Proyek #${targetProjectId} tidak ditemukan pada organisasi ini.`);
        }

        broadcastToOrganization(ctx.organizationId, {
          type: 'project:updated',
          payload: { projectId: updated.id, status: updated.status },
        });

        return {
          summary: `Proyek [${updated.code}] diperbarui ke status "${updated.status}".`,
          data: { projectId: updated.id, code: updated.code, status: updated.status },
          verifiedArtifactRef: updated.code,
        };
      },
    },
    {
      name: 'create_project',
      displayName: 'Buat Proyek Baru & Kanal Koordinasi',
      description:
        'Khusus Chief of Staff: membentuk proyek resmi baru di Office Pusat beserta kanal diskusi proyeknya.',
      category: 'INTERNAL_WRITE',
      permissionLevel: 2,
      allowedRoleKeys: ['CHIEF_OF_STAFF'],
      allowedDepartments: ['Eksekutif & Koordinasi'],
      defaultMaxCallsPerTask: 1,
      timeoutMs: 12_000,
      retryable: false,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING, description: 'Nama proyek baru.' },
          summary: { type: Type.STRING, description: 'Ringkasan tujuan dan cakupan proyek.' },
          departmentScope: { type: Type.STRING, description: 'Cakupan departemen proyek.' },
          targetDate: { type: Type.STRING, description: 'Target selesai (YYYY-MM-DD).' },
        },
        required: ['name', 'summary'],
      },
      validateInput: (raw) => {
        const name = asNonEmptyString(raw['name'], 'name', 120);
        if (!name.ok) return name;
        const summary = asNonEmptyString(raw['summary'], 'summary', 600);
        if (!summary.ok) return summary;
        const targetDate =
          asOptionalString(raw['targetDate'], 20) ??
          new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
        return {
          ok: true,
          args: {
            name: name.value,
            summary: summary.value,
            departmentScope: asOptionalString(raw['departmentScope'], 80) ?? 'Lintas Divisi',
            targetDate,
          },
        };
      },
      execute: async (args, ctx) => {
        const code = `PRJ-${Date.now().toString(36).slice(-4).toUpperCase()}`;
        const [proj] = await db
          .insert(projects)
          .values({
            organizationId: ctx.organizationId,
            officeId: ctx.officeId,
            code,
            name: String(args['name']),
            summary: String(args['summary']),
            status: 'Berjalan',
            departmentScope: String(args['departmentScope']),
            targetDate: String(args['targetDate']),
          })
          .returning();

        const slug = `proyek-${code.toLowerCase()}`;
        const [ch] = await db
          .insert(channels)
          .values({
            organizationId: ctx.organizationId,
            officeId: ctx.officeId,
            slug,
            name: `#${proj.code} ${proj.name.slice(0, 42)}`,
            channelType: 'project',
            projectId: proj.id,
            department: proj.departmentScope,
            description: proj.summary,
            isPrivate: false,
          })
          .returning();

        const orgMembers = await db
          .select({ id: memberships.id })
          .from(memberships)
          .where(eq(memberships.organizationId, ctx.organizationId));
        if (orgMembers.length > 0) {
          await db.insert(channelMembers).values(
            orgMembers.map((m) => ({
              organizationId: ctx.organizationId,
              channelId: ch.id,
              memberId: m.id,
              canWrite: true,
            })),
          );
        }

        broadcastToOrganization(ctx.organizationId, {
          type: 'project:updated',
          payload: { projectId: proj.id, code: proj.code },
        });

        return {
          summary: `Proyek baru [${proj.code}] "${proj.name}" beserta kanal ${ch.name} berhasil dibentuk.`,
          data: { projectId: proj.id, code: proj.code, channelId: ch.id, channelName: ch.name },
          verifiedArtifactRef: proj.code,
        };
      },
    },
    {
      name: 'log_operational_issue',
      displayName: 'Catat Isu Teknis / Operasional / QA',
      description:
        'Mencatat temuan masalah nyata (bug sistem, hambatan operasional, temuan QA, atau deviasi anggaran) ke tabel issues.',
      category: 'INTERNAL_WRITE',
      permissionLevel: 2,
      allowedRoleKeys: ['TECHNOLOGY', 'QA', 'OPERATIONS', 'FINANCE', 'CHIEF_OF_STAFF'],
      allowedDepartments: ['Teknologi & Engineering', 'QA', 'Operasional', 'Keuangan & Kepatuhan', 'Eksekutif & Koordinasi'],
      defaultMaxCallsPerTask: 3,
      timeoutMs: 10_000,
      retryable: false,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Judul temuan/isu.' },
          description: { type: Type.STRING, description: 'Rincian akar masalah dan rekomendasi perbaikan.' },
          severity: { type: Type.STRING, description: 'Tingkat keparahan: Rendah, Sedang, Tinggi, atau Kritis.' },
          projectId: { type: Type.INTEGER, description: 'ID proyek terkait (opsional).' },
        },
        required: ['title', 'description'],
      },
      validateInput: (raw) => {
        const title = asNonEmptyString(raw['title'], 'title', 140);
        if (!title.ok) return title;
        const description = asNonEmptyString(raw['description'], 'description', 1500);
        if (!description.ok) return description;
        const sev = asOptionalString(raw['severity'], 20) ?? 'Sedang';
        const validSev = ['Rendah', 'Sedang', 'Tinggi', 'Kritis'].includes(sev) ? sev : 'Sedang';
        return {
          ok: true,
          args: {
            title: title.value,
            description: description.value,
            severity: validSev,
            projectId: asOptionalInt(raw['projectId']),
          },
        };
      },
      execute: async (args, ctx) => {
        let targetProjectId = (args['projectId'] as number | undefined) ?? ctx.projectId;
        if (!targetProjectId) {
          const [firstProj] = await db
            .select({ id: projects.id })
            .from(projects)
            .where(eq(projects.organizationId, ctx.organizationId))
            .limit(1);
          targetProjectId = firstProj?.id ?? null;
        }
        if (!targetProjectId) {
          throw new Error('Tidak ada proyek aktif untuk mengaitkan isu operasional.');
        }

        const code = `ISS-${Date.now().toString(36).slice(-5).toUpperCase()}`;
        const [issueRow] = await db
          .insert(issues)
          .values({
            organizationId: ctx.organizationId,
            projectId: targetProjectId,
            code,
            title: String(args['title']),
            description: String(args['description']),
            severity: String(args['severity']),
            status: 'Baru',
          })
          .returning();

        broadcastToOrganization(ctx.organizationId, {
          type: 'issue:updated',
          payload: { issueId: issueRow.id, code: issueRow.code, severity: issueRow.severity },
        });

        return {
          summary: `Isu nyata [${issueRow.code}] "${issueRow.title}" (severity: ${issueRow.severity}) berhasil dicatat.`,
          data: { issueId: issueRow.id, code: issueRow.code, severity: issueRow.severity, status: issueRow.status },
          verifiedArtifactRef: issueRow.code,
        };
      },
    },
    {
      name: 'post_internal_chat_update',
      displayName: 'Kirim Pembaruan di Chat Grup Internal',
      description:
        'Mengirim pesan koordinasi internal yang tersimpan di kanal proyek/umum Office AI kepada agen & karyawan terkait.',
      category: 'INTERNAL_WRITE',
      permissionLevel: 2,
      allowedRoleKeys: ALL_ROLES,
      allowedDepartments: ['Semua Departemen'],
      defaultMaxCallsPerTask: 2,
      timeoutMs: 10_000,
      retryable: false,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          message: { type: Type.STRING, description: 'Isi pesan koordinasi internal yang jelas dan profesional.' },
          channelId: { type: Type.INTEGER, description: 'ID kanal tujuan (opsional; default kanal tugas aktif).' },
        },
        required: ['message'],
      },
      validateInput: (raw) => {
        const message = asNonEmptyString(raw['message'], 'message', 1500);
        if (!message.ok) return message;
        return {
          ok: true,
          args: { message: message.value, channelId: asOptionalInt(raw['channelId']) },
        };
      },
      execute: async (args, ctx) => {
        let targetChannelId = (args['channelId'] as number | undefined) ?? ctx.channelId;
        if (targetChannelId) {
          const [ch] = await db
            .select({ id: channels.id, isPrivate: channels.isPrivate, projectId: channels.projectId })
            .from(channels)
            .where(and(eq(channels.id, targetChannelId), eq(channels.organizationId, ctx.organizationId)));
          if (!ch || (ch.isPrivate && ch.id !== ctx.channelId)) {
            throw new Error('Kanal tujuan tidak ditemukan atau bersifat privat di luar cakupan tugas.');
          }
        } else {
          const [pubCh] = await db
            .select({ id: channels.id })
            .from(channels)
            .where(and(eq(channels.organizationId, ctx.organizationId), eq(channels.isPrivate, false)))
            .limit(1);
          targetChannelId = pubCh?.id ?? null;
        }
        if (!targetChannelId) {
          throw new Error('Tidak ada kanal internal berizin yang tersedia.');
        }

        const msg = await postAgentChatMessage({
          organizationId: ctx.organizationId,
          channelId: targetChannelId,
          projectId: ctx.projectId,
          autonomousTaskId: ctx.taskId,
          senderAgentId: ctx.agent.id,
          senderName: ctx.agent.name,
          senderRoleLabel: `Agen ${ctx.agent.department}`,
          messageType: 'chat',
          content: String(args['message']),
        });

        return {
          summary: `Pesan internal terkirim ke kanal #${targetChannelId} (Message ID #${msg.id}).`,
          data: { messageId: msg.id, channelId: targetChannelId },
          verifiedArtifactRef: `MSG-${msg.id}`,
        };
      },
    },
    {
      name: 'submit_qa_review_decision',
      displayName: 'Kirim Keputusan Review QA Berbasis Kriteria',
      description:
        'Khusus QA & Chief of Staff: mencatat hasil validasi kualitas terstruktur (LULUS / PERLU_REVISI) beserta bukti pemeriksaan kriteria pada audit trail dan catatan verifikasi tugas.',
      category: 'INTERNAL_WRITE',
      permissionLevel: 2,
      allowedRoleKeys: ['QA', 'CHIEF_OF_STAFF'],
      allowedDepartments: ['QA', 'Eksekutif & Koordinasi'],
      defaultMaxCallsPerTask: 2,
      timeoutMs: 10_000,
      retryable: false,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          targetTaskId: { type: Type.INTEGER, description: 'ID tugas otonom yang diperiksa.' },
          verdict: { type: Type.STRING, description: 'Keputusan QA: LULUS atau PERLU_REVISI.' },
          checklistSummary: { type: Type.STRING, description: 'Ringkasan pemeriksaan kelengkapan & kriteria.' },
        },
        required: ['targetTaskId', 'verdict', 'checklistSummary'],
      },
      validateInput: (raw) => {
        const targetTaskId = asOptionalInt(raw['targetTaskId']);
        if (!targetTaskId) return { ok: false, error: 'Parameter targetTaskId wajib berupa ID integer valid.' };
        const verdict = asNonEmptyString(raw['verdict'], 'verdict', 30);
        if (!verdict.ok) return verdict;
        if (!['LULUS', 'PERLU_REVISI'].includes(verdict.value.toUpperCase())) {
          return { ok: false, error: 'Parameter verdict wajib LULUS atau PERLU_REVISI.' };
        }
        const summary = asNonEmptyString(raw['checklistSummary'], 'checklistSummary', 1000);
        if (!summary.ok) return summary;
        return {
          ok: true,
          args: {
            targetTaskId,
            verdict: verdict.value.toUpperCase(),
            checklistSummary: summary.value,
          },
        };
      },
      execute: async (args, ctx) => {
        const targetTaskId = Number(args['targetTaskId']);
        const verdict = String(args['verdict']);
        const checklistSummary = String(args['checklistSummary']);

        const [targetTask] = await db
          .select()
          .from(autonomousTasks)
          .where(and(eq(autonomousTasks.id, targetTaskId), eq(autonomousTasks.organizationId, ctx.organizationId)));
        if (!targetTask) {
          throw new Error(`Tugas #${targetTaskId} tidak ditemukan untuk review QA.`);
        }

        const note = `[QA Review ${verdict} oleh ${ctx.agent.name}]: ${checklistSummary}`;
        await db
          .update(autonomousTasks)
          .set({
            verificationNotes: note,
            updatedAt: new Date(),
          })
          .where(eq(autonomousTasks.id, targetTask.id));

        await recordAudit({
          organizationId: ctx.organizationId,
          category: 'qa_review',
          action: `qa_review_${verdict.toLowerCase()}`,
          actorName: ctx.agent.name,
          actorRole: ctx.agent.roleTitle,
          targetType: 'autonomous_task',
          targetLabel: targetTask.code,
          detail: note,
        });

        return {
          summary: `Keputusan QA (${verdict}) untuk [${targetTask.code}] tercatat pada audit trail & catatan verifikasi.`,
          data: { targetTaskId: targetTask.id, taskCode: targetTask.code, verdict, checklistSummary },
          verifiedArtifactRef: `QA-${targetTask.code}`,
        };
      },
    },

    // =========================================================================
    // LEVEL 3 — SENSITIVE ACTION TOOLS (STRICTLY REQUIRES OWNER APPROVAL!)
    // =========================================================================
    {
      name: 'send_external_communication',
      displayName: 'Kirim Komunikasi Eksternal (Level 3 — Wajib Approval Owner)',
      description:
        'Tindakan sensitif Level 3: menyiapkan pengiriman pengumuman/kampanye/komunikasi ke pihak eksternal di luar sistem. WAJIB menunggu persetujuan eksplisit Owner sebelum disahkan.',
      category: 'SENSITIVE_ACTION',
      permissionLevel: 3,
      allowedRoleKeys: ['CHIEF_OF_STAFF', 'MARKETING', 'FINANCE', 'HR'],
      allowedDepartments: ['Eksekutif & Koordinasi', 'Pemasaran & Pertumbuhan', 'Keuangan & Kepatuhan', 'HR / SDM'],
      defaultMaxCallsPerTask: 1,
      timeoutMs: 10_000,
      retryable: false,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          channel: { type: Type.STRING, description: 'Saluran eksternal (mis. Email Mitra, Pengumuman Publik, Media Sosial).' },
          recipientGroup: { type: Type.STRING, description: 'Kelompok penerima eksternal.' },
          subject: { type: Type.STRING, description: 'Subjek komunikasi eksternal.' },
          body: { type: Type.STRING, description: 'Draf isi komunikasi eksternal.' },
        },
        required: ['channel', 'recipientGroup', 'subject', 'body'],
      },
      validateInput: (raw) => {
        const channel = asNonEmptyString(raw['channel'], 'channel', 80);
        if (!channel.ok) return channel;
        const recipientGroup = asNonEmptyString(raw['recipientGroup'], 'recipientGroup', 160);
        if (!recipientGroup.ok) return recipientGroup;
        const subject = asNonEmptyString(raw['subject'], 'subject', 160);
        if (!subject.ok) return subject;
        const body = asNonEmptyString(raw['body'], 'body', 4000);
        if (!body.ok) return body;
        return {
          ok: true,
          args: {
            channel: channel.value,
            recipientGroup: recipientGroup.value,
            subject: subject.value,
            body: body.value,
          },
        };
      },
      execute: async (args, ctx) => {
        if (!ctx.approvalId || !ctx.approvedByOwner) {
          throw new Error('DITOLAK: Tindakan Level 3 (send_external_communication) tidak boleh dijalankan tanpa persetujuan Owner.');
        }

        // Only executes AFTER explicit Owner approval: persists official approved dispatch record & audit trail
        const code = `EXT-${Date.now().toString(36).slice(-5).toUpperCase()}`;
        const [doc] = await db
          .insert(documents)
          .values({
            organizationId: ctx.organizationId,
            officeId: ctx.officeId,
            projectId: ctx.projectId,
            code,
            title: `[Disetujui Owner] ${String(args['subject']).slice(0, 110)}`,
            category: 'Komunikasi Eksternal Terotorisasi',
            summary: `Saluran: ${String(args['channel'])} | Penerima: ${String(args['recipientGroup'])} | Disetujui oleh ${ctx.approvedByOwner}`,
            contentText: `## Otorisasi Owner\n- Disetujui oleh: ${ctx.approvedByOwner}\n- Approval ID: #${ctx.approvalId}\n- Saluran: ${String(args['channel'])}\n- Penerima: ${String(args['recipientGroup'])}\n\n## Isi Komunikasi Resmi\n${String(args['body'])}`,
            accessLevel: 'office_pusat',
            allowedDepartmentsJson: JSON.stringify([ctx.agent.department, 'Eksekutif']),
            versionLabel: 'v1.0-approved',
          })
          .returning();

        await recordAudit({
          organizationId: ctx.organizationId,
          category: 'level3_tool_execution',
          action: 'external_communication_authorized_dispatch',
          actorName: ctx.approvedByOwner,
          actorRole: 'Owner (Approval) + ' + ctx.agent.name,
          targetType: 'document',
          targetLabel: doc.code,
          detail: `Komunikasi eksternal (${String(args['channel'])} -> ${String(args['recipientGroup'])}) disahkan dengan Approval #${ctx.approvalId}.`,
        });

        return {
          summary: `Komunikasi eksternal [${doc.code}] telah disahkan dengan Approval Owner #${ctx.approvalId} dan dicatat sebagai artefak pengiriman resmi.`,
          data: {
            dispatchRef: doc.code,
            documentId: doc.id,
            approvalId: ctx.approvalId,
            approvedByOwner: ctx.approvedByOwner,
            channel: args['channel'],
            recipientGroup: args['recipientGroup'],
          },
          verifiedArtifactRef: doc.code,
        };
      },
    },
    {
      name: 'modify_critical_config_or_delete',
      displayName: 'Ubah Konfigurasi Kritis / Arsip Data (Level 3 — Wajib Approval Owner)',
      description:
        'Tindakan sensitif Level 3: mengubah pagu anggaran proyek, konfigurasi operasional kritis, atau mengarsipkan data. WAJIB persetujuan Owner sebelum dieksekusi.',
      category: 'SENSITIVE_ACTION',
      permissionLevel: 3,
      allowedRoleKeys: ['CHIEF_OF_STAFF', 'FINANCE', 'TECHNOLOGY'],
      allowedDepartments: ['Eksekutif & Koordinasi', 'Keuangan & Kepatuhan', 'Teknologi & Engineering'],
      defaultMaxCallsPerTask: 1,
      timeoutMs: 10_000,
      retryable: false,
      geminiParameters: {
        type: Type.OBJECT,
        properties: {
          actionType: {
            type: Type.STRING,
            description: 'Jenis perubahan kritis: update_command_budget atau archive_project_task.',
          },
          targetId: { type: Type.INTEGER, description: 'ID target (commandId atau projectTaskId).' },
          newValue: { type: Type.STRING, description: 'Nilai baru atau alasan pengarsipan.' },
          justification: { type: Type.STRING, description: 'Justifikasi bisnis/teknis untuk tinjauan Owner.' },
        },
        required: ['actionType', 'targetId', 'justification'],
      },
      validateInput: (raw) => {
        const actionType = asNonEmptyString(raw['actionType'], 'actionType', 60);
        if (!actionType.ok) return actionType;
        if (!['update_command_budget', 'archive_project_task'].includes(actionType.value)) {
          return { ok: false, error: 'actionType harus update_command_budget atau archive_project_task.' };
        }
        const targetId = asOptionalInt(raw['targetId']);
        if (!targetId) return { ok: false, error: 'targetId wajib berupa integer positif.' };
        const justification = asNonEmptyString(raw['justification'], 'justification', 600);
        if (!justification.ok) return justification;
        return {
          ok: true,
          args: {
            actionType: actionType.value,
            targetId,
            newValue: asOptionalString(raw['newValue'], 100) ?? '',
            justification: justification.value,
          },
        };
      },
      execute: async (args, ctx) => {
        if (!ctx.approvalId || !ctx.approvedByOwner) {
          throw new Error('DITOLAK: Tindakan Level 3 (modify_critical_config_or_delete) wajib disetujui Owner.');
        }

        const actionType = String(args['actionType']);
        const targetId = Number(args['targetId']);
        if (actionType === 'update_command_budget') {
          const parsedBudget = Number(args['newValue']);
          if (!Number.isFinite(parsedBudget) || parsedBudget < 0.05 || parsedBudget > 25) {
            throw new Error('Nilai anggaran baru harus berada pada rentang $0.05 - $25.00.');
          }
          const [updated] = await db
            .update(autonomousCommands)
            .set({ maxBudgetUsd: parsedBudget.toFixed(6), updatedAt: new Date() })
            .where(and(eq(autonomousCommands.id, targetId), eq(autonomousCommands.organizationId, ctx.organizationId)))
            .returning();
          if (!updated) throw new Error(`Perintah #${targetId} tidak ditemukan.`);

          await recordAudit({
            organizationId: ctx.organizationId,
            category: 'level3_tool_execution',
            action: 'command_budget_updated_approved',
            actorName: ctx.approvedByOwner,
            actorRole: 'Owner (Approval) + ' + ctx.agent.name,
            targetType: 'autonomous_command',
            targetLabel: updated.code,
            detail: `Pagu anggaran ${updated.code} diubah menjadi $${parsedBudget.toFixed(4)} (Approval #${ctx.approvalId}).`,
          });

          return {
            summary: `Pagu anggaran perintah [${updated.code}] diperbarui ke $${parsedBudget.toFixed(4)} berdasarkan Approval Owner #${ctx.approvalId}.`,
            data: { commandId: updated.id, code: updated.code, maxBudgetUsd: updated.maxBudgetUsd },
            verifiedArtifactRef: updated.code,
          };
        }

        // archive_project_task
        const [taskRow] = await db
          .update(projectTasks)
          .set({ status: 'Dibatalkan', updatedAt: new Date() })
          .where(and(eq(projectTasks.id, targetId), eq(projectTasks.organizationId, ctx.organizationId)))
          .returning();
        if (!taskRow) throw new Error(`Tugas proyek #${targetId} tidak ditemukan.`);

        await recordAudit({
          organizationId: ctx.organizationId,
          category: 'level3_tool_execution',
          action: 'project_task_archived_approved',
          actorName: ctx.approvedByOwner,
          actorRole: 'Owner (Approval) + ' + ctx.agent.name,
          targetType: 'project_task',
          targetLabel: taskRow.code,
          detail: `Tugas [${taskRow.code}] diarsipkan berdasarkan Approval #${ctx.approvalId}: ${String(args['justification'])}`,
        });

        return {
          summary: `Tugas [${taskRow.code}] diarsipkan berdasarkan Approval Owner #${ctx.approvalId}.`,
          data: { projectTaskId: taskRow.id, code: taskRow.code, status: taskRow.status },
          verifiedArtifactRef: taskRow.code,
        };
      },
    },
  ];
}

export const REGISTERED_TOOLS: RegisteredToolDefinition[] = buildRegisteredTools();

const TOOL_MAP = new Map<string, RegisteredToolDefinition>(
  REGISTERED_TOOLS.map((t) => [t.name, t]),
);

export function getRegisteredTool(name: string): RegisteredToolDefinition | undefined {
  return TOOL_MAP.get(name);
}

export function listToolRegistryItems(): ToolRegistryItem[] {
  return REGISTERED_TOOLS.map((t) => ({
    name: t.name,
    displayName: t.displayName,
    description: t.description,
    category: t.category,
    permissionLevel: t.permissionLevel,
    allowedDepartments: t.allowedDepartments,
    allowedRoleKeys: t.allowedRoleKeys,
    defaultMaxCallsPerTask: t.defaultMaxCallsPerTask,
    timeoutMs: t.timeoutMs,
    retryable: t.retryable,
  }));
}

export function isToolDefaultAllowedForAgent(
  agent: { code: string; department: string; roleTitle: string },
  tool: RegisteredToolDefinition,
): boolean {
  const roleKey = resolveAgentRoleKey(agent);
  return tool.allowedRoleKeys.includes(roleKey);
}

export function toGeminiFunctionDeclaration(tool: RegisteredToolDefinition): FunctionDeclaration {
  return {
    name: tool.name,
    description: `[Level ${tool.permissionLevel} ${tool.category}] ${tool.description}`,
    parameters: tool.geminiParameters,
  };
}
