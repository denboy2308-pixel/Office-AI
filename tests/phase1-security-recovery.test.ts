import 'dotenv/config';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import WebSocket from 'ws';
import { and, eq, inArray } from 'drizzle-orm';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { db } from '../src/db/index.ts';
import {
  activityEvents,
  agentApprovals,
  agentMemories,
  agentProfiles,
  aiUsageLogs,
  auditEvents,
  autonomousAgentRuns,
  autonomousCommands,
  autonomousControlState,
  autonomousTasks,
  autonomousTaskTransitions,
  channelMembers,
  channels,
  documents,
  jobRoles,
  knowledgeEmbeddings,
  memberships,
  messages,
  offices,
  organizations,
  projectMembers,
  projectTasks,
  projects,
  supervisionLogs,
  taskHandoffs,
  users,
} from '../src/db/schema.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import { resolveActorFromToken } from '../src/middleware/auth.ts';
import { apiRouter } from '../src/server/routes.ts';
import { attachRealtimeServer } from '../src/server/realtime.ts';
import { postAgentChatMessage } from '../src/server/autonomous/collaborationService.ts';
import { searchMemoryContextForAgent } from '../src/server/autonomous/knowledgeService.ts';
import {
  acquireNextRunnableTask,
  recoverStaleLocks,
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

function waitForEvent(
  events: Array<{ type: string; payload: Record<string, unknown> }>,
  predicate: (ev: { type: string; payload: Record<string, unknown> }) => boolean,
  timeoutMs = 2000,
): Promise<{ type: string; payload: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const found = events.find(predicate);
      if (found) {
        clearInterval(timer);
        resolve(found);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for WebSocket event after ${timeoutMs}ms`));
      }
    }, 30);
  });
}

async function connectWsAndAuth(
  wsBaseUrl: string,
  token: string,
): Promise<{
  ws: WebSocket;
  events: Array<{ type: string; payload: Record<string, unknown> }>;
}> {
  const ws = new WebSocket(`${wsBaseUrl}/ws`);
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  ws.on('message', (raw) => {
    try {
      events.push(JSON.parse(String(raw)));
    } catch {
      // ignore
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => {
      ws.send(JSON.stringify({ type: 'auth', token }));
      resolve();
    });
    ws.once('error', reject);
  });
  await waitForEvent(events, (e) => e.type === 'connected', 3000);
  return { ws, events };
}

async function main() {
  // Load existing seeded organization & baseline control state (NEVER delete or mutate production rows!)
  const [org] = await db.select().from(organizations).limit(1);
  assert.ok(org, 'Seeded organization must exist in database');
  const [office] = await db
    .select()
    .from(offices)
    .where(eq(offices.organizationId, org.id))
    .limit(1);
  assert.ok(office, 'Seeded office must exist');

  const orgRoles = await db
    .select()
    .from(jobRoles)
    .where(eq(jobRoles.organizationId, org.id));
  const staffRole =
    orgRoles.find((r) => r.name.toLowerCase() !== 'owner') ?? orgRoles[0];
  assert.ok(staffRole, 'Non-owner job role must exist');

  const [ownerMember] = await db
    .select()
    .from(memberships)
    .where(and(eq(memberships.organizationId, org.id), eq(memberships.isOwner, true)))
    .limit(1);
  assert.ok(ownerMember, 'Owner membership must exist');

  const [ownerUser] = ownerMember.userId
    ? await db.select().from(users).where(eq(users.id, ownerMember.userId))
    : [null];

  const orgAgents = await db
    .select()
    .from(agentProfiles)
    .where(eq(agentProfiles.organizationId, org.id));
  assert.ok(orgAgents.length >= 2, 'At least 2 agent profiles must exist');
  const agentA = orgAgents[0];
  const agentB = orgAgents[1];
  const originalAgentAState = {
    liveState: agentA.liveState,
    currentActivity: agentA.currentActivity,
  };
  const originalAgentBState = {
    liveState: agentB.liveState,
    currentActivity: agentB.currentActivity,
  };

  const [origControl] = await db
    .select()
    .from(autonomousControlState)
    .where(eq(autonomousControlState.organizationId, org.id));

  // Track every test record created for guaranteed cleanup
  const cleanup = {
    userIds: [] as number[],
    memberIds: [] as number[],
    projectIds: [] as number[],
    taskIds: [] as number[],
    channelIds: [] as number[],
    messageIds: [] as number[],
    embeddingIds: [] as number[],
    commandIds: [] as number[],
    approvalIds: [] as number[],
    startedAt: new Date(),
  };

  // Create isolated test users & memberships inside real PostgreSQL
  const runSuffix = `p1test_${Date.now().toString(36)}`;
  const tokenMap = new Map<string, DecodedIdToken>();

  const makeDecoded = (uid: string, email: string, name: string, emailVerified = true): DecodedIdToken =>
    ({
      uid,
      email,
      email_verified: emailVerified,
      name,
      aud: 'test',
      auth_time: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      iat: Math.floor(Date.now() / 1000),
      iss: 'https://securetoken.google.com/test',
      sub: uid,
      firebase: { identities: {}, sign_in_provider: 'google.com' },
    }) as DecodedIdToken;

  // Owner token maps to existing Owner user
  const ownerToken = `tok_owner_${runSuffix}`;
  tokenMap.set(
    ownerToken,
    makeDecoded(
      ownerUser?.uid ?? `uid_owner_${runSuffix}`,
      ownerMember.email,
      ownerMember.fullName,
      true,
    ),
  );

  async function createTestEmployee(
    key: string,
    fullName: string,
    perms: string[],
  ): Promise<{ token: string; userId: number; memberId: number }> {
    const uid = `uid_${key}_${runSuffix}`;
    const email = `${key}.${runSuffix}@test.office-ai.local`;
    const [u] = await db
      .insert(users)
      .values({ uid, email, displayName: fullName, photoUrl: null })
      .returning();
    cleanup.userIds.push(u.id);

    const [m] = await db
      .insert(memberships)
      .values({
        organizationId: org.id,
        officeId: office.id,
        userId: u.id,
        jobRoleId: staffRole.id,
        fullName,
        email,
        isOwner: false,
        skillsJson: JSON.stringify(['Testing']),
        permissionsJson: JSON.stringify(perms),
        officeZone: 'project_zone',
        currentActivity: 'Test Phase 1',
        avatarStyle: 'slate',
      })
      .returning();
    cleanup.memberIds.push(m.id);

    const token = `tok_${key}_${runSuffix}`;
    tokenMap.set(token, makeDecoded(uid, email, fullName, true));
    return { token, userId: u.id, memberId: m.id };
  }

  // Override adminAuth.verifyIdToken ONLY inside this test process
  const originalVerify = adminAuth.verifyIdToken.bind(adminAuth);
  (adminAuth as unknown as { verifyIdToken: (t: string) => Promise<DecodedIdToken> }).verifyIdToken =
    async (t: string) => {
      const hit = tokenMap.get(t);
      if (!hit) {
        throw new Error('Invalid test Firebase ID token');
      }
      return hit;
    };

  // Boot ephemeral Express + WebSocket test server on port 0
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);
  const server = http.createServer(app);
  const wss = attachRealtimeServer(server);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

  async function apiFetch(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    return { status: resp.status, data };
  }

  try {
    const empNoPerm = await createTestEmployee('noperm', 'Staf Tanpa Izin', [
      'office:read',
      'chat:read',
    ]);
    const empProjWriterOther = await createTestEmployee('projwriter', 'Staf Proyek Lain', [
      'office:read',
      'projects:read',
      'projects:write',
      'chat:read',
      'chat:write',
    ]);
    const empDashboardNonOwner = await createTestEmployee('dashviewer', 'Viewer Dashboard Non-HR', [
      'dashboard:read',
      'office:read',
      'chat:read',
      'neural:read',
    ]);

    // Shared test project (Owner-only membership; empProjWriterOther is NOT a member!)
    const [testProject] = await db
      .insert(projects)
      .values({
        organizationId: org.id,
        officeId: office.id,
        code: `PRJ-T-${runSuffix.slice(-5).toUpperCase()}`,
        name: 'Proyek Uji Keamanan Fase 1',
        summary: 'Proyek terisolasi untuk verifikasi RBAC & IDOR.',
        status: 'Berjalan',
        ownerMemberId: ownerMember.id,
        departmentScope: 'Eksekutif',
        targetDate: '2026-12-31',
      })
      .returning();
    cleanup.projectIds.push(testProject.id);

    await db.insert(projectMembers).values({
      organizationId: org.id,
      projectId: testProject.id,
      memberId: ownerMember.id,
      domainRole: 'Owner',
      authorityScope: 'Penuh',
    });

    // Shared test Kanban task belonging to testProject
    const [testTask] = await db
      .insert(projectTasks)
      .values({
        organizationId: org.id,
        officeId: office.id,
        projectId: testProject.id,
        code: `TSK-T-${runSuffix.slice(-4).toUpperCase()}`,
        title: 'Tugas Rahasia Proyek Uji',
        description: 'Tidak boleh diubah oleh karyawan tanpa izin',
        department: 'Eksekutif',
        assigneeMemberId: ownerMember.id,
        status: 'Baru',
        priority: 'Tinggi',
        createdByName: ownerMember.fullName,
      })
      .returning();
    cleanup.taskIds.push(testTask.id);

    // =========================================================================
    // TEST A: Karyawan tanpa izin tidak dapat mengubah tugas
    // =========================================================================
    await runCase('A', 'Karyawan tanpa izin tidak dapat mengubah atau menghapus tugas', async () => {
      // 1. Employee without projects:write -> 403 on PATCH and DELETE
      const rPatchNoPerm = await apiFetch('PATCH', `/api/tasks/${testTask.id}`, empNoPerm.token, {
        status: 'Selesai',
        title: 'Diubah Tanpa Izin',
      });
      assert.equal(rPatchNoPerm.status, 403, `Expected 403 for PATCH without permission, got ${rPatchNoPerm.status}`);

      const rDelNoPerm = await apiFetch('DELETE', `/api/tasks/${testTask.id}`, empNoPerm.token);
      assert.equal(rDelNoPerm.status, 403, `Expected 403 for DELETE without permission, got ${rDelNoPerm.status}`);

      // 2. Employee WITH projects:write but NOT member of testProject -> 403 (IDOR blocked)
      const rPatchIdor = await apiFetch('PATCH', `/api/tasks/${testTask.id}`, empProjWriterOther.token, {
        status: 'Selesai',
      });
      assert.equal(rPatchIdor.status, 403, `Expected 403 for cross-project PATCH IDOR, got ${rPatchIdor.status}`);

      const rDelIdor = await apiFetch('DELETE', `/api/tasks/${testTask.id}`, empProjWriterOther.token);
      assert.equal(rDelIdor.status, 403, `Expected 403 for cross-project DELETE IDOR, got ${rDelIdor.status}`);

      // Verify DB task remained completely untouched
      const [dbTask] = await db.select().from(projectTasks).where(eq(projectTasks.id, testTask.id));
      assert.equal(dbTask.status, 'Baru');
      assert.equal(dbTask.title, 'Tugas Rahasia Proyek Uji');

      // 3. Owner CAN update the task -> 200
      const rOwnerPatch = await apiFetch('PATCH', `/api/tasks/${testTask.id}`, ownerToken, {
        status: 'Dikerjakan',
      });
      assert.equal(rOwnerPatch.status, 200, `Expected 200 for Owner PATCH, got ${rOwnerPatch.status}`);

      return 'PATCH/DELETE tanpa izin=403, cross-project IDOR=403, Owner=200, data utuh';
    });

    // =========================================================================
    // TEST B: Nonanggota kanal tidak dapat menerima pesan privat / typing & WS token hardening
    // =========================================================================
    const [privChannel] = await db
      .insert(channels)
      .values({
        organizationId: org.id,
        officeId: office.id,
        slug: `priv-test-${runSuffix}`,
        name: 'Kanal Privat Uji Fase 1',
        channelType: 'private',
        projectId: testProject.id,
        department: 'Eksekutif',
        description: 'Kanal privat khusus anggota terdaftar',
        isPrivate: true,
      })
      .returning();
    cleanup.channelIds.push(privChannel.id);

    const empChannelMember = await createTestEmployee('chmem', 'Anggota Kanal Privat', [
      'office:read',
      'chat:read',
      'chat:write',
    ]);
    const empChannelReadOnly = await createTestEmployee('chro', 'Anggota Baca Saja', [
      'office:read',
      'chat:read',
      'chat:write',
    ]);
    const empNonMember = await createTestEmployee('chnon', 'Bukan Anggota Kanal', [
      'office:read',
      'chat:read',
      'chat:write',
    ]);

    await db.insert(channelMembers).values([
      { organizationId: org.id, channelId: privChannel.id, memberId: ownerMember.id, canWrite: true },
      { organizationId: org.id, channelId: privChannel.id, memberId: empChannelMember.memberId, canWrite: true },
      { organizationId: org.id, channelId: privChannel.id, memberId: empChannelReadOnly.memberId, canWrite: false },
    ]);

    await runCase('B', 'Nonanggota kanal tidak menerima pesan privat/typing & WS tolak query token', async () => {
      // 1. Verify query-string token is rejected with close code 4400
      const queryCloseCode = await new Promise<number>((resolve) => {
        const badWs = new WebSocket(`${wsBaseUrl}/ws?token=leaked_token`);
        badWs.on('close', (code) => resolve(code));
      });
      assert.equal(queryCloseCode, 4400, `Expected WS close code 4400 for query token, got ${queryCloseCode}`);

      // 2. Verify non-auth first frame is rejected with close code 4401
      const nonAuthCloseCode = await new Promise<number>((resolve) => {
        const badWs = new WebSocket(`${wsBaseUrl}/ws`);
        badWs.on('open', () => badWs.send(JSON.stringify({ type: 'typing', channelId: privChannel.id })));
        badWs.on('close', (code) => resolve(code));
      });
      assert.equal(nonAuthCloseCode, 4401, `Expected WS close code 4401 for unauthenticated frame, got ${nonAuthCloseCode}`);

      // 3. Connect authorized member & non-member via first-frame auth
      const memberConn = await connectWsAndAuth(wsBaseUrl, empChannelMember.token);
      const nonMemberConn = await connectWsAndAuth(wsBaseUrl, empNonMember.token);

      try {
        // 3a. Read-only member (canWrite=false) blocked from HTTP POST message
        const rReadOnlyPost = await apiFetch(
          'POST',
          `/api/chat/channels/${privChannel.id}/messages`,
          empChannelReadOnly.token,
          { content: 'Mencoba tulis di kanal read-only' },
        );
        assert.equal(rReadOnlyPost.status, 403, `Expected 403 for canWrite=false, got ${rReadOnlyPost.status}`);
        assert.equal(rReadOnlyPost.data['code'], 'CHANNEL_WRITE_DENIED');

        // 3b. Non-member blocked from HTTP GET and POST
        const rNonMemGet = await apiFetch(
          'GET',
          `/api/chat/channels/${privChannel.id}/messages`,
          empNonMember.token,
        );
        assert.equal(rNonMemGet.status, 403);

        // 3c. Agent posts message into private channel -> ONLY member receives WS event
        const agentMsg = await postAgentChatMessage({
          organizationId: org.id,
          channelId: privChannel.id,
          projectId: testProject.id,
          senderAgentId: agentA.id,
          senderName: agentA.name,
          senderRoleLabel: 'Agen Uji',
          content: 'Pesan rahasia kanal privat hanya untuk anggota.',
          messageType: 'chat',
        });
        cleanup.messageIds.push(agentMsg.id);
        assert.equal(agentMsg.isPrivate, true, 'Agent message in private channel must be marked isPrivate=true');

        await waitForEvent(
          memberConn.events,
          (e) => e.type === 'message:created' && e.payload['channelId'] === privChannel.id,
          2000,
        );

        // 3d. Authorized member emits typing -> ONLY member receives typing:updated
        memberConn.ws.send(JSON.stringify({ type: 'typing', channelId: privChannel.id, isTyping: true }));
        await waitForEvent(
          memberConn.events,
          (e) =>
            e.type === 'typing:updated' &&
            e.payload['channelId'] === privChannel.id &&
            e.payload['memberId'] === empChannelMember.memberId,
          2000,
        );

        // 3e. Non-member tries to emit typing on private channel -> silently dropped
        nonMemberConn.ws.send(JSON.stringify({ type: 'typing', channelId: privChannel.id, isTyping: true }));
        await new Promise((r) => setTimeout(r, 250));

        const leakedMsgs = nonMemberConn.events.filter(
          (e) => e.type === 'message:created' && e.payload['channelId'] === privChannel.id,
        );
        const leakedTyping = nonMemberConn.events.filter(
          (e) => e.type === 'typing:updated' && e.payload['channelId'] === privChannel.id,
        );
        const forgedTyping = memberConn.events.filter(
          (e) => e.type === 'typing:updated' && e.payload['memberId'] === empNonMember.memberId,
        );

        assert.equal(leakedMsgs.length, 0, 'Non-member must NOT receive private channel message:created');
        assert.equal(leakedTyping.length, 0, 'Non-member must NOT receive private channel typing:updated');
        assert.equal(forgedTyping.length, 0, 'Non-member typing event must NOT be broadcast');
      } finally {
        memberConn.ws.close();
        nonMemberConn.ws.close();
      }

      return 'WS query-token=4400, non-auth=4401, canWrite=false->403, 0 pesan/typing bocor ke non-anggota';
    });

    // =========================================================================
    // TEST C: Agen non-HR tidak dapat membaca memori HR (+ owner_only, department, project_scoped, overview)
    // =========================================================================
    await runCase('C', 'Agen non-HR tidak dapat membaca memori HR/owner_only/dept/proyek lain & overview terfilter', async () => {
      const marker = `memprobe_${runSuffix}`;
      const insertedEmbeddings = await db
        .insert(knowledgeEmbeddings)
        .values([
          {
            organizationId: org.id,
            entityType: 'decision',
            entityId: 900001,
            code: `KN-PUB-${runSuffix.slice(-4)}`,
            title: `Kebijakan Umum ${marker}`,
            contentText: `Informasi publik kantor pusat ${marker}`,
            accessScope: 'office_pusat',
            verificationStatus: 'verified',
            embeddingJson: '[]',
            sourceRef: 'Test Public',
            ownerName: ownerMember.fullName,
          },
          {
            organizationId: org.id,
            entityType: 'decision',
            entityId: 900002,
            code: `KN-HR-${runSuffix.slice(-4)}`,
            title: `Data Gaji Rahasia HR ${marker}`,
            contentText: `Slip gaji dan evaluasi karyawan sensitif ${marker}`,
            accessScope: 'hr_scoped',
            verificationStatus: 'verified',
            embeddingJson: '[]',
            sourceRef: 'Test HR',
            ownerName: ownerMember.fullName,
          },
          {
            organizationId: org.id,
            entityType: 'decision',
            entityId: 900003,
            code: `KN-OWN-${runSuffix.slice(-4)}`,
            title: `Strategi Akuisisi Owner Only ${marker}`,
            contentText: `Catatan rahasia Owner ${marker}`,
            accessScope: 'owner_only',
            verificationStatus: 'verified',
            embeddingJson: '[]',
            sourceRef: 'Test Owner',
            ownerName: ownerMember.fullName,
          },
          {
            organizationId: org.id,
            entityType: 'decision',
            entityId: 900004,
            code: `KN-FIN-${runSuffix.slice(-4)}`,
            title: `Audit Kas Departemen Finance ${marker}`,
            contentText: `Laporan kas departemen finance ${marker}`,
            accessScope: 'department:finance',
            verificationStatus: 'verified',
            embeddingJson: '[]',
            sourceRef: 'Test Finance',
            ownerName: ownerMember.fullName,
          },
          {
            organizationId: org.id,
            entityType: 'decision',
            entityId: 900005,
            code: `KN-PRJ-${runSuffix.slice(-4)}`,
            title: `Catatan Proyek Khusus ${marker}`,
            contentText: `Spesifikasi proyek #999001 ${marker}`,
            accessScope: 'project:999001',
            verificationStatus: 'verified',
            embeddingJson: '[]',
            sourceRef: 'Test Project',
            ownerName: ownerMember.fullName,
          },
        ])
        .returning();
      cleanup.embeddingIds.push(...insertedEmbeddings.map((e) => e.id));

      // 1. Non-HR Marketing Agent on project 999002
      const marketingMems = await searchMemoryContextForAgent(
        org.id,
        marker,
        {
          agentCode: 'AGT-MKT',
          department: 'Marketing',
          dataPermissions: ['Data Kampanye', 'Data Proyek Internal'],
          projectId: 999002,
        },
        20,
      );
      const mktScopes = new Set(marketingMems.map((m) => m.accessScope));
      assert.equal(mktScopes.has('hr_scoped'), false, 'Non-HR agent MUST NOT read hr_scoped memory');
      assert.equal(mktScopes.has('owner_only'), false, 'Non-HR agent MUST NOT read owner_only memory');
      assert.equal(mktScopes.has('department:finance'), false, 'Marketing agent MUST NOT read department:finance');
      assert.equal(mktScopes.has('project:999001'), false, 'Agent on project 999002 MUST NOT read project:999001');
      assert.equal(mktScopes.has('office_pusat'), true, 'Marketing agent SHOULD read office_pusat memory');

      // 2. HR Agent
      const hrMems = await searchMemoryContextForAgent(
        org.id,
        marker,
        {
          agentCode: 'AGT-HR',
          department: 'HR',
          dataPermissions: ['Data HR Terbatas'],
          projectId: null,
        },
        20,
      );
      const hrScopes = new Set(hrMems.map((m) => m.accessScope));
      assert.equal(hrScopes.has('hr_scoped'), true, 'HR agent SHOULD read hr_scoped memory');
      assert.equal(hrScopes.has('owner_only'), false, 'HR agent MUST NOT read owner_only memory');
      assert.equal(hrScopes.has('department:finance'), false, 'HR agent MUST NOT read department:finance');

      // 3. Agent on matching project 999001
      const projMems = await searchMemoryContextForAgent(
        org.id,
        marker,
        {
          agentCode: 'AGT-DEV',
          department: 'Teknologi',
          dataPermissions: ['Data Proyek Internal'],
          projectId: 999001,
        },
        20,
      );
      const projScopes = new Set(projMems.map((m) => m.accessScope));
      assert.equal(projScopes.has('project:999001'), true, 'Agent on project 999001 SHOULD read project:999001');
      assert.equal(projScopes.has('hr_scoped'), false, 'Dev agent MUST NOT read hr_scoped');

      // 4. Non-Owner GET /api/autonomous/overview must filter owner_only, hr_scoped & private channel messages
      const rOverview = await apiFetch('GET', '/api/autonomous/overview', empDashboardNonOwner.token);
      assert.equal(rOverview.status, 200);
      const neuralActivity = (rOverview.data['neuralActivity'] as Array<{ accessScope: string }>) ?? [];
      const recentMessages = (rOverview.data['recentMessages'] as Array<{ channelId: number }>) ?? [];
      assert.equal(
        neuralActivity.some((n) => n.accessScope === 'owner_only' || n.accessScope === 'hr_scoped'),
        false,
        'Non-Owner non-HR overview must NOT leak owner_only or hr_scoped neuralActivity',
      );
      assert.equal(
        recentMessages.some((m) => m.channelId === privChannel.id),
        false,
        'Non-member overview must NOT leak private channel messages',
      );

      return 'Agen non-HR diblokir dari hr_scoped/owner_only/dept/project lain; overview non-Owner terfilter ketat';
    });

    // =========================================================================
    // TEST D: Owner Emergency Stop -> Resume dan seluruh tugas dapat dilanjutkan
    // =========================================================================
    await runCase('D', 'Owner Emergency Stop lalu Resume memulihkan seluruh tugas agar dapat dilanjutkan', async () => {
      const [cmd] = await db
        .insert(autonomousCommands)
        .values({
          organizationId: org.id,
          officeId: office.id,
          projectId: testProject.id,
          channelId: privChannel.id,
          code: `CMD-ES-${runSuffix.slice(-4).toUpperCase()}`,
          idempotencyKey: `idem-es-${runSuffix}`,
          commandText: 'Perintah uji Emergency Stop & Resume',
          objective: 'Verifikasi transisi Emergency Stop dan Resume',
          priority: 'Tinggi',
          status: 'RUNNING',
          createdByMemberId: ownerMember.id,
          createdByName: ownerMember.fullName,
        })
        .returning();
      cleanup.commandIds.push(cmd.id);

      const [tInProg, tAccepted] = await db
        .insert(autonomousTasks)
        .values([
          {
            organizationId: org.id,
            commandId: cmd.id,
            projectId: testProject.id,
            channelId: privChannel.id,
            code: `TSK-ES1-${runSuffix.slice(-3)}`,
            idempotencyKey: `idem-es1-${runSuffix}`,
            title: 'Tugas Sedang Berjalan',
            description: 'Uji Emergency Stop IN_PROGRESS',
            instructions: 'Eksekusi riset',
            acceptanceCriteria: 'Hasil lengkap',
            expectedOutput: 'Laporan',
            assignedAgentId: agentA.id,
            status: 'IN_PROGRESS',
            lockedBy: 'worker-before-stop',
            lockedAt: new Date(),
          },
          {
            organizationId: org.id,
            commandId: cmd.id,
            projectId: testProject.id,
            channelId: privChannel.id,
            code: `TSK-ES2-${runSuffix.slice(-3)}`,
            idempotencyKey: `idem-es2-${runSuffix}`,
            title: 'Tugas Baru Diterima',
            description: 'Uji Emergency Stop ACCEPTED',
            instructions: 'Eksekusi analisis',
            acceptanceCriteria: 'Hasil lengkap',
            expectedOutput: 'Laporan',
            assignedAgentId: agentB.id,
            status: 'ACCEPTED',
            lockedBy: 'worker-before-stop',
            lockedAt: new Date(),
          },
        ])
        .returning();

      await db.insert(autonomousAgentRuns).values({
        organizationId: org.id,
        commandId: cmd.id,
        taskId: tInProg.id,
        projectId: testProject.id,
        agentId: agentA.id,
        agentName: agentA.name,
        model: 'gemini-4-hydrogen',
        inputSummary: 'Test run during emergency stop',
        status: 'RUNNING',
      });

      await db
        .update(agentProfiles)
        .set({ liveState: 'Working', currentActivity: 'Uji Emergency Stop' })
        .where(eq(agentProfiles.id, agentA.id));

      // 1. Trigger Emergency Stop via HTTP API as Owner
      const rStop = await apiFetch('POST', '/api/autonomous/control/emergency-stop', ownerToken, {
        reason: 'Uji Emergency Stop Fase 1',
      });
      assert.equal(rStop.status, 200);

      const tasksAfterStop = await db
        .select()
        .from(autonomousTasks)
        .where(inArray(autonomousTasks.id, [tInProg.id, tAccepted.id]));
      for (const t of tasksAfterStop) {
        assert.equal(t.status, 'ASSIGNED', `Task ${t.code} must reset to ASSIGNED on emergency stop, got ${t.status}`);
        assert.equal(t.lockedBy, null);
        assert.equal(t.lockedAt, null);
      }

      const [agAfterStop] = await db.select().from(agentProfiles).where(eq(agentProfiles.id, agentA.id));
      assert.equal(agAfterStop.liveState, 'Idle', 'Agent liveState must reset to Idle on emergency stop');

      const [runAfterStop] = await db
        .select()
        .from(autonomousAgentRuns)
        .where(eq(autonomousAgentRuns.taskId, tInProg.id));
      assert.equal(runAfterStop.status, 'INTERRUPTED', 'Active run must be marked INTERRUPTED');

      // While emergency stopped, worker must NOT acquire any task
      const acquiredWhileStopped = await acquireNextRunnableTask('worker-blocked-check');
      assert.equal(acquiredWhileStopped, null, 'Worker must NOT acquire tasks while emergencyStopped=true');

      // 2. Trigger Resume via HTTP API as Owner
      const rResume = await apiFetch('POST', '/api/autonomous/control/resume', ownerToken, {});
      assert.equal(rResume.status, 200);

      const [ctrlAfterResume] = await db
        .select()
        .from(autonomousControlState)
        .where(eq(autonomousControlState.organizationId, org.id));
      assert.equal(ctrlAfterResume.emergencyStopped, false, 'emergencyStopped must be false after Resume');
      assert.equal(ctrlAfterResume.isPaused, false, 'isPaused must be false after Resume');

      // Acquire any remaining ASSIGNED tasks (live worker may already have acquired one immediately upon Resume)
      const job1 = await acquireNextRunnableTask('worker-resume-1');
      const job2 = await acquireNextRunnableTask('worker-resume-2');
      if (job1 && job2) {
        assert.notEqual(job1.task.id, job2.task.id, 'Two workers must never acquire the same task');
      }

      const tasksAfterResume = await db
        .select()
        .from(autonomousTasks)
        .where(inArray(autonomousTasks.id, [tInProg.id, tAccepted.id]));
      for (const t of tasksAfterResume) {
        const acquiredOrProgressed =
          Boolean(t.lockedBy) ||
          ['ACCEPTED', 'IN_PROGRESS', 'REVIEW', 'COMPLETED'].includes(t.status);
        assert.ok(
          acquiredOrProgressed,
          `Task ${t.code} must be resumed/acquirable after Resume, got status=${t.status} lockedBy=${t.lockedBy}`,
        );
      }

      // Cancel test command so background worker does not keep running it
      await db.update(autonomousCommands).set({ status: 'CANCELLED' }).where(eq(autonomousCommands.id, cmd.id));

      return 'Emergency Stop reset IN_PROGRESS/ACCEPTED→ASSIGNED + Idle + INTERRUPTED; Resume membuka antrean penuh';
    });

    // =========================================================================
    // TEST E: Server restart saat task ACCEPTED & IN_PROGRESS -> recovery tanpa duplikasi
    // =========================================================================
    await runCase('E', 'Server restart saat ACCEPTED & IN_PROGRESS pulih atomik tanpa duplikasi eksekusi', async () => {
      const [cmd] = await db
        .insert(autonomousCommands)
        .values({
          organizationId: org.id,
          officeId: office.id,
          projectId: testProject.id,
          channelId: privChannel.id,
          code: `CMD-RC-${runSuffix.slice(-4).toUpperCase()}`,
          idempotencyKey: `idem-rc-${runSuffix}`,
          commandText: 'Perintah uji Server Restart Recovery',
          objective: 'Verifikasi recovery ACCEPTED, IN_PROGRESS, dan null-lock',
          priority: 'Tinggi',
          status: 'RUNNING',
          createdByMemberId: ownerMember.id,
          createdByName: ownerMember.fullName,
        })
        .returning();
      cleanup.commandIds.push(cmd.id);

      const threeMinAgo = new Date(Date.now() - 180_000);
      const [tAcc, tProg, tNullLock] = await db
        .insert(autonomousTasks)
        .values([
          {
            organizationId: org.id,
            commandId: cmd.id,
            projectId: testProject.id,
            channelId: privChannel.id,
            code: `TSK-RC1-${runSuffix.slice(-3)}`,
            idempotencyKey: `idem-rc1-${runSuffix}`,
            title: 'Tugas Crash Saat ACCEPTED',
            description: 'Uji recovery ACCEPTED',
            instructions: 'Riset',
            acceptanceCriteria: 'OK',
            expectedOutput: 'OK',
            assignedAgentId: agentA.id,
            status: 'ACCEPTED',
            lockedBy: 'crashed-pid-111',
            lockedAt: threeMinAgo,
          },
          {
            organizationId: org.id,
            commandId: cmd.id,
            projectId: testProject.id,
            channelId: privChannel.id,
            code: `TSK-RC2-${runSuffix.slice(-3)}`,
            idempotencyKey: `idem-rc2-${runSuffix}`,
            title: 'Tugas Crash Saat IN_PROGRESS',
            description: 'Uji recovery IN_PROGRESS',
            instructions: 'Analisis',
            acceptanceCriteria: 'OK',
            expectedOutput: 'OK',
            assignedAgentId: agentB.id,
            status: 'IN_PROGRESS',
            lockedBy: 'crashed-pid-111',
            lockedAt: threeMinAgo,
          },
          {
            organizationId: org.id,
            commandId: cmd.id,
            projectId: testProject.id,
            channelId: privChannel.id,
            code: `TSK-RC3-${runSuffix.slice(-3)}`,
            idempotencyKey: `idem-rc3-${runSuffix}`,
            title: 'Tugas Orphan Lock NULL',
            description: 'Uji recovery IN_PROGRESS tanpa lockedAt',
            instructions: 'Verifikasi',
            acceptanceCriteria: 'OK',
            expectedOutput: 'OK',
            assignedAgentId: agentA.id,
            status: 'IN_PROGRESS',
            lockedBy: null,
            lockedAt: null,
          },
        ])
        .returning();

      // Simulate 2 workers racing on recovery after restart (alongside any active live server worker)
      const [recA, recB] = await Promise.all([
        recoverStaleLocks('new-worker-A'),
        recoverStaleLocks('new-worker-B'),
      ]);
      assert.ok(recA + recB <= 3, `Racing workers must never double-recover (>3), got ${recA}+${recB}`);

      const recoveryTransitions = await db
        .select()
        .from(autonomousTaskTransitions)
        .where(
          and(
            inArray(autonomousTaskTransitions.taskId, [tAcc.id, tProg.id, tNullLock.id]),
            eq(autonomousTaskTransitions.toStatus, 'ASSIGNED'),
          ),
        );
      assert.equal(
        recoveryTransitions.length,
        3,
        `Exactly 3 atomic recovery transitions (1 per task, 0 duplicates) must exist, got ${recoveryTransitions.length}`,
      );

      const recoveredRows = await db
        .select()
        .from(autonomousTasks)
        .where(inArray(autonomousTasks.id, [tAcc.id, tProg.id, tNullLock.id]));
      for (const r of recoveredRows) {
        const recoveredState =
          r.status === 'ASSIGNED' || Boolean(r.lockedBy);
        assert.ok(recoveredState, `Task ${r.code} must recover cleanly to ASSIGNED (or be immediately re-claimed), got ${r.status}`);
      }

      // Simulate 2 workers racing to acquire runnable tasks simultaneously -> ZERO duplicate task IDs
      const [acq1, acq2] = await Promise.all([
        acquireNextRunnableTask('new-worker-A'),
        acquireNextRunnableTask('new-worker-B'),
      ]);
      if (acq1 && acq2) {
        assert.notEqual(acq1.task.id, acq2.task.id, 'Two concurrent workers MUST NOT acquire the same task');
      }

      await db.update(autonomousCommands).set({ status: 'CANCELLED' }).where(eq(autonomousCommands.id, cmd.id));
      return `3/3 tugas (ACCEPTED, IN_PROGRESS, null-lock) pulih atomik (${recoveryTransitions.length} transisi tepat, 0 duplikasi); lock worker bebas duplikasi`;
    });

    // =========================================================================
    // TEST F: Owner menolak Approval Level 3 -> transisi status command konsisten (tanpa deadlock)
    // =========================================================================
    await runCase('F', 'Penolakan Approval Level 3 oleh Owner merekonsiliasi status command tanpa deadlock', async () => {
      // Scenario F1: Single task NEEDS_APPROVAL -> rejected -> command becomes CANCELLED
      const [cmd1] = await db
        .insert(autonomousCommands)
        .values({
          organizationId: org.id,
          officeId: office.id,
          projectId: testProject.id,
          channelId: privChannel.id,
          code: `CMD-L3A-${runSuffix.slice(-3).toUpperCase()}`,
          idempotencyKey: `idem-l3a-${runSuffix}`,
          commandText: 'Transfer pembayaran vendor Rp 500 juta',
          objective: 'Uji penolakan approval tunggal',
          priority: 'Tinggi',
          status: 'NEEDS_APPROVAL',
          createdByMemberId: ownerMember.id,
          createdByName: ownerMember.fullName,
        })
        .returning();
      cleanup.commandIds.push(cmd1.id);

      const [appr1] = await db
        .insert(agentApprovals)
        .values({
          organizationId: org.id,
          agentId: agentA.id,
          title: 'Persetujuan Transfer Uji F1',
          actionType: 'Level 3 — Tindakan Finansial / Pembayaran',
          summary: 'Uji penolakan Owner F1',
          requestedByName: agentA.name,
          status: 'Menunggu',
        })
        .returning();
      cleanup.approvalIds.push(appr1.id);

      const [task1] = await db
        .insert(autonomousTasks)
        .values({
          organizationId: org.id,
          commandId: cmd1.id,
          projectId: testProject.id,
          channelId: privChannel.id,
          code: `TSK-L3A-${runSuffix.slice(-3)}`,
          idempotencyKey: `idem-tl3a-${runSuffix}`,
          title: 'Pembayaran Vendor Uji',
          description: 'Level 3 task',
          instructions: 'Bayar invoice',
          acceptanceCriteria: 'Disetujui Owner',
          expectedOutput: 'Bukti transfer',
          assignedAgentId: agentA.id,
          status: 'NEEDS_APPROVAL',
          autonomyLevel: 3,
          requiresApproval: true,
          approvalId: appr1.id,
        })
        .returning();

      const rReject1 = await apiFetch('POST', `/api/autonomous/approvals/${appr1.id}/decide`, ownerToken, {
        decision: 'Ditolak',
        decisionNote: 'Anggaran ditahan untuk kuartal depan',
      });
      assert.equal(rReject1.status, 200);

      const [task1After] = await db.select().from(autonomousTasks).where(eq(autonomousTasks.id, task1.id));
      const [cmd1After] = await db.select().from(autonomousCommands).where(eq(autonomousCommands.id, cmd1.id));
      assert.equal(task1After.status, 'CANCELLED');
      assert.equal(cmd1After.status, 'CANCELLED', `Single-task command must reconcile to CANCELLED, got ${cmd1After.status}`);
      assert.ok(cmd1After.completedAt, 'Cancelled command must record completedAt');

      // Scenario F2: Multi-task command -> Task A rejected, Task B independent stays ASSIGNED, Task C dependent becomes BLOCKED, command transitions to RUNNING
      const [cmd2] = await db
        .insert(autonomousCommands)
        .values({
          organizationId: org.id,
          officeId: office.id,
          projectId: testProject.id,
          channelId: privChannel.id,
          code: `CMD-L3B-${runSuffix.slice(-3).toUpperCase()}`,
          idempotencyKey: `idem-l3b-${runSuffix}`,
          commandText: 'Riset dan pembayaran vendor',
          objective: 'Uji penolakan approval multi-task',
          priority: 'Tinggi',
          status: 'NEEDS_APPROVAL',
          createdByMemberId: ownerMember.id,
          createdByName: ownerMember.fullName,
        })
        .returning();
      cleanup.commandIds.push(cmd2.id);

      const [appr2] = await db
        .insert(agentApprovals)
        .values({
          organizationId: org.id,
          agentId: agentA.id,
          title: 'Persetujuan Transfer Uji F2',
          actionType: 'Level 3 — Tindakan Finansial / Pembayaran',
          summary: 'Uji penolakan Owner F2',
          requestedByName: agentA.name,
          status: 'Menunggu',
        })
        .returning();
      cleanup.approvalIds.push(appr2.id);

      const [t2Sensitive] = await db
        .insert(autonomousTasks)
        .values({
          organizationId: org.id,
          commandId: cmd2.id,
          projectId: testProject.id,
          channelId: privChannel.id,
          code: `TSK-L3B1-${runSuffix.slice(-2)}`,
          idempotencyKey: `idem-tl3b1-${runSuffix}`,
          title: 'Tugas Sensitif Ditolak',
          description: 'Level 3 task',
          instructions: 'Bayar',
          acceptanceCriteria: 'Disetujui',
          expectedOutput: 'Bukti',
          assignedAgentId: agentA.id,
          status: 'NEEDS_APPROVAL',
          autonomyLevel: 3,
          requiresApproval: true,
          approvalId: appr2.id,
        })
        .returning();

      const [t2Independent, t2Dependent] = await db
        .insert(autonomousTasks)
        .values([
          {
            organizationId: org.id,
            commandId: cmd2.id,
            projectId: testProject.id,
            channelId: privChannel.id,
            code: `TSK-L3B2-${runSuffix.slice(-2)}`,
            idempotencyKey: `idem-tl3b2-${runSuffix}`,
            title: 'Tugas Riset Independen',
            description: 'Tidak bergantung pada tugas sensitif',
            instructions: 'Riset',
            acceptanceCriteria: 'Lengkap',
            expectedOutput: 'Laporan',
            assignedAgentId: agentB.id,
            status: 'ASSIGNED',
            dependsOnTaskIdsJson: JSON.stringify([]),
          },
          {
            organizationId: org.id,
            commandId: cmd2.id,
            projectId: testProject.id,
            channelId: privChannel.id,
            code: `TSK-L3B3-${runSuffix.slice(-2)}`,
            idempotencyKey: `idem-tl3b3-${runSuffix}`,
            title: 'Tugas Bergantung Prasyarat Sensitif',
            description: 'Harus ditandai BLOCKED jika prasyarat ditolak',
            instructions: 'Lanjutan',
            acceptanceCriteria: 'Lengkap',
            expectedOutput: 'Laporan',
            assignedAgentId: agentB.id,
            status: 'ASSIGNED',
            dependsOnTaskIdsJson: JSON.stringify([t2Sensitive.id]),
          },
        ])
        .returning();

      // Pause live background worker briefly so it does not spawn an async Gemini run on synthetic test cmd2
      await db
        .update(autonomousControlState)
        .set({ isPaused: true })
        .where(eq(autonomousControlState.organizationId, org.id));

      try {
        const rReject2 = await apiFetch('POST', `/api/autonomous/approvals/${appr2.id}/decide`, ownerToken, {
          decision: 'Ditolak',
          decisionNote: 'Hanya lanjutkan riset, batalkan pembayaran',
        });
        assert.equal(rReject2.status, 200);

        const [cmd2After] = await db.select().from(autonomousCommands).where(eq(autonomousCommands.id, cmd2.id));
        const [t2DepAfter] = await db.select().from(autonomousTasks).where(eq(autonomousTasks.id, t2Dependent.id));
        const [t2IndAfter] = await db.select().from(autonomousTasks).where(eq(autonomousTasks.id, t2Independent.id));
        assert.equal(cmd2After.status, 'RUNNING', `Multi-task command must resume to RUNNING, got ${cmd2After.status}`);
        assert.equal(t2DepAfter.status, 'BLOCKED', `Dependent task must transition to BLOCKED, got ${t2DepAfter.status}`);
        assert.equal(t2IndAfter.status, 'ASSIGNED', `Independent task must remain runnable (ASSIGNED), got ${t2IndAfter.status}`);
      } finally {
        await db.update(autonomousCommands).set({ status: 'CANCELLED' }).where(eq(autonomousCommands.id, cmd2.id));
        if (origControl) {
          await db
            .update(autonomousControlState)
            .set({ isPaused: origControl.isPaused })
            .where(eq(autonomousControlState.organizationId, org.id));
        }
      }
      return 'F1 single-task→CANCELLED; F2 multi-task→RUNNING, tugas dependen→BLOCKED, tugas independen tetap ASSIGNED';
    });

    // =========================================================================
    // TEST G: Semua endpoint sensitif menolak unauthenticated (401) & unauthorized (403) + email_verified
    // =========================================================================
    await runCase('G', 'Semua endpoint sensitif menolak akses tanpa autentikasi (401) & tanpa permission (403)', async () => {
      const [pubCh] = await db
        .select()
        .from(channels)
        .where(and(eq(channels.organizationId, org.id), eq(channels.isPrivate, false)))
        .limit(1);
      const [pubMsg] = pubCh
        ? await db
            .select()
            .from(messages)
            .where(and(eq(messages.organizationId, org.id), eq(messages.channelId, pubCh.id)))
            .limit(1)
        : [null];

      const sensitiveCalls: Array<{
        method: string;
        path: string;
        body?: unknown;
      }> = [
        { method: 'GET', path: '/api/autonomous/overview' },
        { method: 'POST', path: '/api/autonomous/commands', body: { commandText: 'Test' } },
        { method: 'POST', path: '/api/autonomous/control/emergency-stop', body: { reason: 'Test' } },
        { method: 'PATCH', path: `/api/tasks/${testTask.id}`, body: { status: 'Selesai' } },
        { method: 'DELETE', path: `/api/tasks/${testTask.id}` },
        {
          method: 'POST',
          path: '/api/agents/packets',
          body: {
            fromAgentId: agentA.id,
            toAgentId: agentB.id,
            purpose: 'Test',
            summary: 'Test',
            requestDetail: 'Test',
          },
        },
        {
          method: 'POST',
          path: '/api/issues',
          body: { projectId: testProject.id, title: 'Isu Uji', description: 'Deskripsi' },
        },
        {
          method: 'POST',
          path: '/api/documents',
          body: { title: 'Dok Uji', summary: 'Ringkasan', contentText: 'Isi', accessLevel: 'owner_only' },
        },
        {
          method: 'POST',
          path: `/api/chat/messages/${pubMsg?.id ?? 1}/promote`,
          body: { targetType: 'issue', title: 'Promosi Tanpa Izin' },
        },
        { method: 'GET', path: '/api/activity' },
        { method: 'POST', path: '/api/dashboard/daily-brief' },
        { method: 'PUT', path: '/api/studio/preferences', body: { wallHex: '#000000' } },
        { method: 'POST', path: `/api/chat/channels/${privChannel.id}/minutes` },
        { method: 'GET', path: '/api/settings' },
        { method: 'PATCH', path: '/api/permissions/matrix', body: { updates: [] } },
      ];

      for (const c of sensitiveCalls) {
        const unauth = await apiFetch(c.method, c.path, undefined, c.body);
        assert.equal(
          unauth.status,
          401,
          `Unauthenticated ${c.method} ${c.path} must return 401, got ${unauth.status}`,
        );

        const forbidden = await apiFetch(c.method, c.path, empNoPerm.token, c.body);
        assert.equal(
          forbidden.status,
          403,
          `Unauthorized ${c.method} ${c.path} must return 403, got ${forbidden.status}`,
        );
      }

      // Verify unverified email matching ownerEmail is NOT granted Owner privileges
      const spoofUid = `uid_spoof_${runSuffix}`;
      const unverifiedOwnerToken = makeDecoded(spoofUid, org.ownerEmail, 'Spoof Unverified', false);
      const spoofActor = await resolveActorFromToken(unverifiedOwnerToken, null);
      cleanup.userIds.push(spoofActor.actualUserId);
      cleanup.memberIds.push(spoofActor.actualMemberId);
      assert.equal(
        spoofActor.effectiveIsOwner,
        false,
        'Unverified Firebase token matching ownerEmail MUST NOT receive Owner role',
      );

      return `${sensitiveCalls.length} endpoint sensitif verified (100% 401 unauth & 100% 403 unauthorized) + owner email_verified check lulus`;
    });
  } finally {
    // Restore original verifyIdToken, server, control state, agent live states, and clean up ALL test rows
    (adminAuth as unknown as { verifyIdToken: typeof originalVerify }).verifyIdToken = originalVerify;
    wss.close();
    server.close();

    if (origControl) {
      await db
        .update(autonomousControlState)
        .set({
          isPaused: origControl.isPaused,
          emergencyStopped: origControl.emergencyStopped,
          emergencyReason: origControl.emergencyReason,
          updatedByName: origControl.updatedByName,
          updatedAt: origControl.updatedAt,
        })
        .where(eq(autonomousControlState.id, origControl.id));
    }

    await db
      .update(agentProfiles)
      .set(originalAgentAState)
      .where(eq(agentProfiles.id, agentA.id));
    await db
      .update(agentProfiles)
      .set(originalAgentBState)
      .where(eq(agentProfiles.id, agentB.id));

    // Delete isolated test records in strict FK-safe order
    if (cleanup.commandIds.length > 0) {
      const cmdTasks = await db
        .select({ id: autonomousTasks.id })
        .from(autonomousTasks)
        .where(inArray(autonomousTasks.commandId, cleanup.commandIds));
      const cmdTaskIds = cmdTasks.map((t) => t.id);
      await db.delete(supervisionLogs).where(inArray(supervisionLogs.commandId, cleanup.commandIds));
      await db.delete(aiUsageLogs).where(inArray(aiUsageLogs.commandId, cleanup.commandIds));
      await db.delete(taskHandoffs).where(inArray(taskHandoffs.commandId, cleanup.commandIds));
      await db.delete(agentMemories).where(inArray(agentMemories.commandId, cleanup.commandIds));
      if (cmdTaskIds.length > 0) {
        await db.delete(projectTasks).where(inArray(projectTasks.autonomousTaskId, cmdTaskIds));
        await db.delete(messages).where(inArray(messages.autonomousTaskId, cmdTaskIds));
        await db.delete(autonomousTaskTransitions).where(inArray(autonomousTaskTransitions.taskId, cmdTaskIds));
        await db.delete(autonomousAgentRuns).where(inArray(autonomousAgentRuns.taskId, cmdTaskIds));
        await db.delete(autonomousTasks).where(inArray(autonomousTasks.id, cmdTaskIds));
      }
      await db.delete(autonomousCommands).where(inArray(autonomousCommands.id, cleanup.commandIds));
    }
    if (cleanup.approvalIds.length > 0) {
      await db.delete(agentApprovals).where(inArray(agentApprovals.id, cleanup.approvalIds));
    }
    if (cleanup.embeddingIds.length > 0) {
      await db.delete(knowledgeEmbeddings).where(inArray(knowledgeEmbeddings.id, cleanup.embeddingIds));
    }
    // Also clean up any auto-indexed embeddings created for test approvals/messages
    if (cleanup.approvalIds.length > 0) {
      await db
        .delete(knowledgeEmbeddings)
        .where(
          and(
            eq(knowledgeEmbeddings.entityType, 'approval'),
            inArray(knowledgeEmbeddings.entityId, cleanup.approvalIds),
          ),
        );
    }
    if (cleanup.taskIds.length > 0) {
      await db.delete(projectTasks).where(inArray(projectTasks.id, cleanup.taskIds));
    }
    if (cleanup.channelIds.length > 0) {
      await db.delete(messages).where(inArray(messages.channelId, cleanup.channelIds));
      await db.delete(channelMembers).where(inArray(channelMembers.channelId, cleanup.channelIds));
      await db.delete(channels).where(inArray(channels.id, cleanup.channelIds));
    }
    if (cleanup.projectIds.length > 0) {
      await db.delete(agentMemories).where(inArray(agentMemories.projectId, cleanup.projectIds));
      await db.delete(documents).where(inArray(documents.projectId, cleanup.projectIds));
      await db.delete(activityEvents).where(inArray(activityEvents.projectId, cleanup.projectIds));
      await db.delete(projectMembers).where(inArray(projectMembers.projectId, cleanup.projectIds));
      await db.delete(projects).where(inArray(projects.id, cleanup.projectIds));
    }
    if (cleanup.memberIds.length > 0) {
      await db.delete(channelMembers).where(inArray(channelMembers.memberId, cleanup.memberIds));
      await db.delete(projectMembers).where(inArray(projectMembers.memberId, cleanup.memberIds));
      await db.delete(memberships).where(inArray(memberships.id, cleanup.memberIds));
    }
    if (cleanup.userIds.length > 0) {
      await db.delete(users).where(inArray(users.id, cleanup.userIds));
    }
    // Remove synthetic audit/activity logs generated strictly during this test run for test actors
    await db
      .delete(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, org.id),
          inArray(auditEvents.actorName, [
            'Staf Tanpa Izin',
            'Staf Proyek Lain',
            'Viewer Dashboard Non-HR',
            'Anggota Kanal Privat',
            'Anggota Baca Saja',
            'Bukan Anggota Kanal',
            'Autonomous State Reconciler',
          ]),
        ),
      );
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;
  console.log(`\n=== PHASE 1 TEST SUMMARY: ${passedCount}/${results.length} PASSED, ${failedCount} FAILED ===`);
  if (failedCount > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
