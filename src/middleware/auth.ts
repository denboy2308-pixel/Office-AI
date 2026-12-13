import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { and, asc, eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { jobRoles, memberships, offices, organizations, users } from '../db/schema.ts';
import { ensureOrganizationSeeded } from '../server/seed.ts';
import type { NavRoute, PermissionKey } from '../shared/types.ts';

export interface EffectiveActorContext {
  organizationId: number;
  officeId: number;
  actualUserId: number;
  actualMemberId: number;
  actualIsOwner: boolean;
  effectiveMemberId: number;
  effectiveName: string;
  effectiveEmail: string;
  effectiveIsOwner: boolean;
  effectiveDepartment: string;
  effectiveJobRoleName: string;
  effectiveAccentColor: string;
  effectiveSkills: string[];
  effectivePermissions: Set<PermissionKey>;
  effectiveOfficeZone: string;
  effectiveCurrentActivity: string;
  isPreviewing: boolean;
}

export interface AuthRequest extends Request {
  firebaseUser?: DecodedIdToken;
  actor?: EffectiveActorContext;
}

export function safeJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function hasPermission(actor: EffectiveActorContext, perm: PermissionKey): boolean {
  if (actor.effectiveIsOwner) return true;
  return actor.effectivePermissions.has(perm);
}

export function computeAllowedRoutes(actor: EffectiveActorContext): NavRoute[] {
  if (actor.effectiveIsOwner) {
    return [
      'dashboard',
      'command-center',
      'neural-network',
      'office-pusat',
      'chat-grup',
      'tambah-cabang',
      'aktivitas',
      'server-pusat',
      'pengaturan',
    ];
  }
  const routes: NavRoute[] = [];
  if (hasPermission(actor, 'office:read')) routes.push('office-pusat');
  if (hasPermission(actor, 'chat:read')) routes.push('chat-grup');
  if (hasPermission(actor, 'neural:read')) routes.push('neural-network');
  if (hasPermission(actor, 'activity:read')) routes.push('aktivitas');
  if (hasPermission(actor, 'server:read')) routes.push('server-pusat');
  if (hasPermission(actor, 'dashboard:read')) {
    routes.unshift('command-center');
    routes.unshift('dashboard');
  }
  if (hasPermission(actor, 'branches:create')) routes.push('tambah-cabang');
  if (hasPermission(actor, 'settings:manage')) routes.push('pengaturan');
  return routes;
}

export async function resolveActorFromToken(
  decoded: DecodedIdToken,
  previewMemberHeader?: string | null,
): Promise<EffectiveActorContext> {
  const uid = decoded.uid;
  const email = decoded.email ?? `${uid}@office-ai.local`;
  const emailVerified = decoded.email_verified === true;
  const displayName = decoded.name ?? email.split('@')[0] ?? 'Owner Office AI';
  const photoUrl = decoded.picture ?? null;

  const [userRow] = await db
    .insert(users)
    .values({ uid, email, displayName, photoUrl })
    .onConflictDoUpdate({
      target: users.uid,
      set: { email, displayName, photoUrl },
    })
    .returning();

  const { organizationId, officeId, ownerMemberId } = await ensureOrganizationSeeded(userRow);

  let [actualMember] = await db
    .select()
    .from(memberships)
    .where(and(eq(memberships.organizationId, organizationId), eq(memberships.userId, userRow.id)));

  if (!actualMember) {
    const [orgRow] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, organizationId));

    const [byEmail] = await db
      .select()
      .from(memberships)
      .where(and(eq(memberships.organizationId, organizationId), eq(memberships.email, email)));

    if (
      byEmail &&
      emailVerified &&
      (byEmail.userId === null || byEmail.userId === userRow.id)
    ) {
      const [linked] = await db
        .update(memberships)
        .set({ userId: userRow.id })
        .where(eq(memberships.id, byEmail.id))
        .returning();
      actualMember = linked;
    } else if (
      orgRow &&
      emailVerified &&
      orgRow.ownerEmail.toLowerCase() === email.toLowerCase()
    ) {
      const [ownerRow] = await db
        .update(memberships)
        .set({ userId: userRow.id, fullName: displayName, email })
        .where(eq(memberships.id, ownerMemberId))
        .returning();
      actualMember = ownerRow;
    } else {
      // Deny-by-default: newly seen or unverified non-owner account gets deterministic lowest-privilege role and read-only access
      const allRoles = await db
        .select()
        .from(jobRoles)
        .where(eq(jobRoles.organizationId, organizationId))
        .orderBy(asc(jobRoles.id));
      const defaultRole =
        allRoles.find((r) => r.name.toLowerCase() !== 'owner') ?? allRoles[0];
      const [created] = await db
        .insert(memberships)
        .values({
          organizationId,
          officeId,
          userId: userRow.id,
          jobRoleId: defaultRole.id,
          fullName: displayName,
          email,
          isOwner: false,
          skillsJson: JSON.stringify(['Koordinasi Tim']),
          permissionsJson: JSON.stringify(['office:read', 'chat:read']),
          officeZone: 'project_zone',
          currentActivity: 'Menunggu penetapan izin oleh Owner',
          avatarStyle: 'slate',
        })
        .returning();
      actualMember = created;
    }
  }

  let effectiveMember = actualMember;
  let isPreviewing = false;

  if (actualMember.isOwner && previewMemberHeader) {
    const parsedId = Number(previewMemberHeader);
    if (Number.isInteger(parsedId) && parsedId > 0 && parsedId !== actualMember.id) {
      const [previewRow] = await db
        .select()
        .from(memberships)
        .where(
          and(eq(memberships.organizationId, organizationId), eq(memberships.id, parsedId)),
        );
      if (previewRow) {
        effectiveMember = previewRow;
        isPreviewing = true;
      }
    }
  }

  const [roleRow] = await db
    .select()
    .from(jobRoles)
    .where(eq(jobRoles.id, effectiveMember.jobRoleId));

  const perms = new Set<PermissionKey>(
    safeJsonArray(effectiveMember.permissionsJson) as PermissionKey[],
  );

  return {
    organizationId,
    officeId,
    actualUserId: userRow.id,
    actualMemberId: actualMember.id,
    actualIsOwner: actualMember.isOwner,
    effectiveMemberId: effectiveMember.id,
    effectiveName: effectiveMember.fullName,
    effectiveEmail: effectiveMember.email,
    effectiveIsOwner: effectiveMember.isOwner,
    effectiveDepartment: roleRow?.department ?? 'Office Pusat',
    effectiveJobRoleName: roleRow?.name ?? 'Anggota',
    effectiveAccentColor: roleRow?.accentColor ?? '#14B8A6',
    effectiveSkills: safeJsonArray(effectiveMember.skillsJson),
    effectivePermissions: perms,
    effectiveOfficeZone: effectiveMember.officeZone,
    effectiveCurrentActivity: effectiveMember.currentActivity,
    isPreviewing,
  };
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Autentikasi diperlukan. Silakan masuk dengan akun Google.' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Token sesi tidak valid.' });
    return;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.firebaseUser = decoded;
    const previewHeader = req.headers['x-office-preview-member'];
    const previewValue = Array.isArray(previewHeader) ? previewHeader[0] : previewHeader;
    req.actor = await resolveActorFromToken(decoded, previewValue ?? null);
    next();
  } catch (error) {
    console.error('Auth verification or actor resolution failed:', error);
    res.status(401).json({ error: 'Sesi tidak valid atau kedaluwarsa. Silakan masuk ulang.' });
  }
};

export function requirePermission(perm: PermissionKey) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    const actor = req.actor;
    if (!actor) {
      res.status(401).json({ error: 'Autentikasi diperlukan.' });
      return;
    }
    if (!hasPermission(actor, perm)) {
      res.status(403).json({
        error: 'Akses ditolak. Peran aktif Anda tidak memiliki izin untuk membuka sumber daya ini.',
        code: 'ACCESS_DENIED',
      });
      return;
    }
    next();
  };
}

export function requireOwner(req: AuthRequest, res: Response, next: NextFunction): void {
  const actor = req.actor;
  if (!actor) {
    res.status(401).json({ error: 'Autentikasi diperlukan.' });
    return;
  }
  if (!actor.effectiveIsOwner) {
    res.status(403).json({
      error: 'Akses ditolak. Tindakan ini hanya tersedia untuk Owner.',
      code: 'OWNER_ONLY',
    });
    return;
  }
  next();
}
