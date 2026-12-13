import { GoogleGenAI } from '@google/genai';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  knowledgeEmbeddings,
  knowledgeRecords,
  knowledgeRelations,
  knowledgeSources,
  projectMembers,
  projects,
} from '../../db/schema.ts';
import { broadcastToOrganization } from '../realtime.ts';
import type { EffectiveActorContext } from '../../middleware/auth.ts';
import type { SemanticSearchResultItem } from '../../shared/types.ts';
import { recordAiUsage } from './auditService.ts';

const EMBEDDING_MODEL = 'gemini-embedding-2';

function getGenAiClient(): GoogleGenAI | null {
  const apiKey = process.env['GEMINI_API_KEY'] ?? process.env['API_KEY'];
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

async function generateEmbeddingVector(
  organizationId: number,
  text: string,
  operation: string,
): Promise<number[]> {
  const ai = getGenAiClient();
  if (!ai) return [];
  const started = Date.now();
  const clipped = text.slice(0, 3000);
  try {
    const res = await ai.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: clipped,
    });
    const values = res.embeddings?.[0]?.values ?? [];
    const approxTokens = Math.max(1, Math.ceil(clipped.length / 4));
    await recordAiUsage({
      organizationId,
      agentName: 'Neural Memory Indexer',
      model: EMBEDDING_MODEL,
      operation,
      promptTokens: approxTokens,
      completionTokens: 0,
      latencyMs: Date.now() - started,
      status: 'success',
    });
    return values;
  } catch (err) {
    console.warn('Embedding generation fallback to lexical matching:', err instanceof Error ? err.message : err);
    return [];
  }
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function lexicalSimilarity(query: string, text: string): number {
  const qTokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2);
  if (!qTokens.length) return 0;
  const hay = text.toLowerCase();
  let matched = 0;
  for (const token of qTokens) {
    if (hay.includes(token)) matched++;
  }
  return matched / qTokens.length;
}

export async function indexMemoryEmbedding(params: {
  organizationId: number;
  entityType:
    | 'owner_command'
    | 'project_history'
    | 'task_execution'
    | 'agent_communication'
    | 'decision'
    | 'document'
    | 'problem_solution'
    | 'lesson'
    | 'approval';
  entityId: number;
  code: string;
  title: string;
  contentText: string;
  accessScope: string;
  verificationStatus: 'draft' | 'verified' | 'official';
  sourceRef: string;
  ownerName: string;
  isSensitive?: boolean;
}) {
  // Security rule: never index private/sensitive information into shared Neural Network memory
  if (params.isSensitive) {
    return null;
  }

  const vector = await generateEmbeddingVector(
    params.organizationId,
    `${params.title}\n${params.contentText}`,
    `embed_${params.entityType}`,
  );

  const existing = await db
    .select()
    .from(knowledgeEmbeddings)
    .where(
      and(
        eq(knowledgeEmbeddings.organizationId, params.organizationId),
        eq(knowledgeEmbeddings.entityType, params.entityType),
        eq(knowledgeEmbeddings.entityId, params.entityId),
      ),
    );

  if (existing.length > 0) {
    const [updated] = await db
      .update(knowledgeEmbeddings)
      .set({
        title: params.title,
        contentText: params.contentText.slice(0, 4000),
        accessScope: params.accessScope,
        verificationStatus: params.verificationStatus,
        embeddingJson: JSON.stringify(vector),
        sourceRef: params.sourceRef,
        ownerName: params.ownerName,
        updatedAt: new Date(),
      })
      .where(eq(knowledgeEmbeddings.id, existing[0].id))
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(knowledgeEmbeddings)
    .values({
      organizationId: params.organizationId,
      entityType: params.entityType,
      entityId: params.entityId,
      code: params.code,
      title: params.title,
      contentText: params.contentText.slice(0, 4000),
      accessScope: params.accessScope,
      verificationStatus: params.verificationStatus,
      embeddingJson: JSON.stringify(vector),
      sourceRef: params.sourceRef,
      ownerName: params.ownerName,
    })
    .returning();

  broadcastToOrganization(params.organizationId, {
    type: 'knowledge:updated',
    payload: { embeddingId: created.id, entityType: params.entityType, code: params.code },
  });

  return created;
}

export async function proposeAutonomousKnowledgeRecord(params: {
  organizationId: number;
  projectId?: number | null;
  ownerMemberId?: number | null;
  ownerName: string;
  nodeType: 'decision' | 'learning' | 'solution' | 'document';
  title: string;
  summary: string;
  problemText?: string | null;
  causeText?: string | null;
  stepsText?: string | null;
  resultText?: string | null;
  preventionText?: string | null;
  sourceType: string;
  sourceRefId?: number | null;
  sourceTitle: string;
  sourceDetail: string;
  accessScope?: string;
  linkedAgentId?: number | null;
  linkedAgentName?: string | null;
}) {
  const existingCount = await db
    .select({ id: knowledgeRecords.id })
    .from(knowledgeRecords)
    .where(eq(knowledgeRecords.organizationId, params.organizationId));
  const code = `KN-AUTO-${String(existingCount.length + 1).padStart(3, '0')}`;

  // Official knowledge must pass verification by Owner — AI proposals always start as 'draft'
  const [record] = await db
    .insert(knowledgeRecords)
    .values({
      organizationId: params.organizationId,
      code,
      nodeType: params.nodeType,
      title: params.title,
      summary: params.summary,
      problemText: params.problemText ?? null,
      causeText: params.causeText ?? null,
      stepsText: params.stepsText ?? null,
      resultText: params.resultText ?? null,
      preventionText: params.preventionText ?? null,
      ownerMemberId: params.ownerMemberId ?? null,
      accessScope: params.accessScope ?? 'office_pusat',
      projectId: params.projectId ?? null,
      verificationStatus: 'draft',
      versionNumber: 1,
    })
    .returning();

  await db.insert(knowledgeSources).values({
    organizationId: params.organizationId,
    knowledgeId: record.id,
    sourceType: params.sourceType,
    sourceRefId: params.sourceRefId ?? null,
    sourceTitle: params.sourceTitle,
    sourceDetail: params.sourceDetail,
  });

  if (params.linkedAgentId && params.linkedAgentName) {
    await db.insert(knowledgeRelations).values({
      organizationId: params.organizationId,
      fromType: 'agent',
      fromId: params.linkedAgentId,
      fromLabel: params.linkedAgentName,
      relationType: 'mengusulkan_pembelajaran',
      toType: 'knowledge',
      toId: record.id,
      toLabel: record.title,
      sourceTitle: params.sourceTitle,
      sourceRef: code,
      createdByName: params.linkedAgentName,
      verificationStatus: 'ai_proposed',
      accessScope: params.accessScope ?? 'office_pusat',
    });
  }

  await indexMemoryEmbedding({
    organizationId: params.organizationId,
    entityType: params.nodeType === 'decision' ? 'decision' : params.nodeType === 'solution' ? 'problem_solution' : 'lesson',
    entityId: record.id,
    code: record.code,
    title: record.title,
    contentText: [
      record.summary,
      record.problemText,
      record.stepsText,
      record.resultText,
      record.preventionText,
    ]
      .filter(Boolean)
      .join('\n'),
    accessScope: record.accessScope,
    verificationStatus: 'draft',
    sourceRef: `${params.sourceTitle} (${code})`,
    ownerName: params.ownerName,
  });

  broadcastToOrganization(params.organizationId, {
    type: 'knowledge:updated',
    payload: { knowledgeId: record.id, code: record.code },
  });

  return record;
}

export function canActorReadScope(
  actor: EffectiveActorContext,
  accessScope: string,
  permittedProjectIds?: Set<number> | null,
  entityProjectId?: number | null,
): boolean {
  if (actor.effectiveIsOwner) return true;
  const normalized = (accessScope || '').trim().toLowerCase();
  if (!normalized) return false;

  if (normalized === 'office_pusat' || normalized === 'public') return true;
  if (normalized === 'owner_only') return false;
  if (normalized === 'hr_scoped') {
    return actor.effectiveDepartment.trim().toLowerCase() === 'hr';
  }
  if (normalized.startsWith('department:')) {
    const targetDept = normalized.slice('department:'.length).trim();
    return Boolean(targetDept) && targetDept === actor.effectiveDepartment.trim().toLowerCase();
  }
  if (normalized === 'department') {
    return false;
  }
  if (normalized.startsWith('project:')) {
    const parsedId = Number(normalized.slice('project:'.length).trim());
    if (!Number.isInteger(parsedId) || parsedId <= 0) return false;
    return Boolean(permittedProjectIds && permittedProjectIds.has(parsedId));
  }
  if (normalized === 'project_scoped') {
    if (!entityProjectId || !permittedProjectIds) return false;
    return permittedProjectIds.has(entityProjectId);
  }
  // Deny-by-default for any unrecognized or restricted scope
  return false;
}

export interface AgentMemoryAccessContext {
  agentCode?: string;
  department?: string;
  dataPermissions: string[];
  projectId?: number | null;
}

export function canAgentReadMemoryScope(
  context: AgentMemoryAccessContext,
  accessScope: string,
): boolean {
  const normalized = (accessScope || '').trim().toLowerCase();
  if (!normalized) return false;

  const perms = new Set(context.dataPermissions.map((p) => p.trim().toLowerCase()));
  const dept = (context.department || '').trim().toLowerCase();

  if (normalized === 'office_pusat' || normalized === 'public') {
    return true;
  }

  if (normalized === 'owner_only') {
    return perms.has('owner_only');
  }

  if (normalized === 'hr_scoped') {
    return (
      dept === 'hr' ||
      dept === 'sdm' ||
      perms.has('hr_scoped') ||
      perms.has('data_hr') ||
      perms.has('hr:read')
    );
  }

  if (normalized.startsWith('department:')) {
    const targetDept = normalized.slice('department:'.length).trim();
    if (!targetDept) return false;
    return (
      dept === targetDept ||
      perms.has(normalized) ||
      perms.has(`dept:${targetDept}`) ||
      perms.has('all_departments')
    );
  }

  if (normalized === 'department') {
    return perms.has('all_departments') || perms.has('owner_only');
  }

  if (normalized.startsWith('project:')) {
    const targetProjectId = Number(normalized.slice('project:'.length).trim());
    if (!Number.isInteger(targetProjectId) || targetProjectId <= 0) return false;
    if (perms.has('all_projects') || perms.has('owner_only')) return true;
    return context.projectId !== null && context.projectId !== undefined && context.projectId === targetProjectId;
  }

  if (normalized === 'project_scoped') {
    if (perms.has('all_projects') || perms.has('owner_only')) return true;
    return context.projectId !== null && context.projectId !== undefined && context.projectId > 0;
  }

  // Deny-by-default for any unknown/custom scope
  return false;
}

async function getActorPermittedProjectIdsForKnowledge(
  actor: EffectiveActorContext,
): Promise<Set<number> | null> {
  if (actor.effectiveIsOwner) return null;
  const [memberProjects, ownedProjects] = await Promise.all([
    db
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.organizationId, actor.organizationId),
          eq(projectMembers.memberId, actor.effectiveMemberId),
        ),
      ),
    db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.organizationId, actor.organizationId),
          eq(projects.ownerMemberId, actor.effectiveMemberId),
        ),
      ),
  ]);
  const set = new Set<number>();
  memberProjects.forEach((r) => set.add(r.projectId));
  ownedProjects.forEach((r) => set.add(r.id));
  return set;
}

export async function semanticSearchKnowledge(
  actor: EffectiveActorContext,
  query: string,
  limit = 8,
): Promise<SemanticSearchResultItem[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  const [queryVec, permittedProjectIds, rows] = await Promise.all([
    generateEmbeddingVector(actor.organizationId, cleanQuery, 'semantic_search_query'),
    getActorPermittedProjectIdsForKnowledge(actor),
    db
      .select()
      .from(knowledgeEmbeddings)
      .where(eq(knowledgeEmbeddings.organizationId, actor.organizationId))
      .orderBy(desc(knowledgeEmbeddings.updatedAt))
      .limit(200),
  ]);

  const scored: SemanticSearchResultItem[] = [];
  for (const row of rows) {
    if (!canActorReadScope(actor, row.accessScope, permittedProjectIds)) continue;
    let vec: number[] = [];
    try {
      const parsed = JSON.parse(row.embeddingJson);
      if (Array.isArray(parsed)) vec = parsed;
    } catch {
      vec = [];
    }

    const vecScore = queryVec.length > 0 && vec.length === queryVec.length
      ? cosineSimilarity(queryVec, vec)
      : 0;
    const lexScore = lexicalSimilarity(cleanQuery, `${row.title} ${row.contentText} ${row.code}`);
    const combined = queryVec.length > 0 && vec.length > 0
      ? Number((vecScore * 0.78 + lexScore * 0.22).toFixed(4))
      : Number(lexScore.toFixed(4));

    if (combined <= 0.05 && queryVec.length === 0) continue;

    scored.push({
      id: row.id,
      entityType: row.entityType,
      entityId: row.entityId,
      code: row.code,
      title: row.title,
      contentSnippet: row.contentText.slice(0, 260),
      accessScope: row.accessScope,
      verificationStatus: row.verificationStatus,
      sourceRef: row.sourceRef,
      ownerName: row.ownerName,
      similarityScore: combined,
      updatedAt: row.updatedAt.toISOString(),
    });
  }

  return scored
    .sort((a, b) => b.similarityScore - a.similarityScore)
    .slice(0, limit);
}

export async function searchMemoryContextForAgent(
  organizationId: number,
  query: string,
  accessContext: string[] | AgentMemoryAccessContext,
  limit = 5,
): Promise<Array<{ code: string; title: string; snippet: string; sourceRef: string; accessScope: string }>> {
  const ctx: AgentMemoryAccessContext = Array.isArray(accessContext)
    ? { dataPermissions: accessContext }
    : accessContext;

  const rows = await db
    .select()
    .from(knowledgeEmbeddings)
    .where(eq(knowledgeEmbeddings.organizationId, organizationId))
    .orderBy(desc(knowledgeEmbeddings.updatedAt))
    .limit(120);

  const scored = rows
    .filter((r) => canAgentReadMemoryScope(ctx, r.accessScope))
    .map((r) => ({
      code: r.code,
      title: r.title,
      snippet: r.contentText.slice(0, 240),
      sourceRef: r.sourceRef,
      accessScope: r.accessScope,
      score: lexicalSimilarity(query, `${r.title} ${r.contentText}`),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return scored.map(({ code, title, snippet, sourceRef, accessScope }) => ({
    code,
    title,
    snippet,
    sourceRef,
    accessScope,
  }));
}
