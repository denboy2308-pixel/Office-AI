import type { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { and, eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { channelMembers, channels } from '../db/schema.ts';
import {
  hasPermission,
  resolveActorFromToken,
  type EffectiveActorContext,
} from '../middleware/auth.ts';
import type { RealtimeDeltaEvent } from '../shared/types.ts';

interface ConnectedClient {
  ws: WebSocket;
  actor: EffectiveActorContext;
  activeChannelId: number | null;
  isAlive: boolean;
}

const clients = new Set<ConnectedClient>();
const AUTH_HANDSHAKE_TIMEOUT_MS = 8_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

export function getOnlineMemberIds(organizationId: number): number[] {
  const ids = new Set<number>();
  for (const c of clients) {
    if (c.actor.organizationId === organizationId && c.ws.readyState === WebSocket.OPEN) {
      ids.add(c.actor.effectiveMemberId);
    }
  }
  return Array.from(ids);
}

export function broadcastToOrganization(
  organizationId: number,
  event: Omit<RealtimeDeltaEvent, 'timestamp'>,
  filter?: (actor: EffectiveActorContext) => boolean,
) {
  const payload = JSON.stringify({
    ...event,
    timestamp: new Date().toISOString(),
  });
  for (const client of clients) {
    if (client.actor.organizationId !== organizationId) continue;
    if (client.ws.readyState !== WebSocket.OPEN) continue;
    if (filter && !filter(client.actor)) continue;
    try {
      client.ws.send(payload);
    } catch {
      // Ignore broken socket; close handler cleans up
    }
  }
}

export async function getAllowedChannelMemberIds(
  organizationId: number,
  channelId: number,
): Promise<Set<number> | null> {
  const [ch] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.id, channelId), eq(channels.organizationId, organizationId)));
  if (!ch) return null;

  const rows = await db
    .select({ memberId: channelMembers.memberId })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.organizationId, organizationId),
        eq(channelMembers.channelId, channelId),
      ),
    );
  return new Set(rows.map((r) => r.memberId));
}

export async function getActorChannelMembership(
  actor: EffectiveActorContext,
  channelId: number,
): Promise<{ exists: boolean; isMember: boolean; canWrite: boolean }> {
  const [ch] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.id, channelId), eq(channels.organizationId, actor.organizationId)));
  if (!ch) return { exists: false, isMember: false, canWrite: false };
  if (actor.effectiveIsOwner) return { exists: true, isMember: true, canWrite: true };

  const [row] = await db
    .select({ canWrite: channelMembers.canWrite })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.organizationId, actor.organizationId),
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.memberId, actor.effectiveMemberId),
      ),
    );
  if (!row) return { exists: true, isMember: false, canWrite: false };
  return { exists: true, isMember: true, canWrite: Boolean(row.canWrite) };
}

export async function broadcastToChannel(
  organizationId: number,
  channelId: number,
  event: Omit<RealtimeDeltaEvent, 'timestamp'>,
) {
  const allowedMemberIds = await getAllowedChannelMemberIds(organizationId, channelId);
  if (!allowedMemberIds) return;

  broadcastToOrganization(
    organizationId,
    event,
    (targetActor) =>
      targetActor.effectiveIsOwner || allowedMemberIds.has(targetActor.effectiveMemberId),
  );
}

export function attachRealtimeServer(
  httpServer: HttpServer,
  options?: {
    verifyToken?: (token: string, preview?: string | null) => Promise<EffectiveActorContext>;
  },
) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  const heartbeatTimer = setInterval(() => {
    for (const client of clients) {
      if (!client.isAlive) {
        try {
          client.ws.terminate();
        } catch {
          // ignore
        }
        clients.delete(client);
        continue;
      }
      client.isAlive = false;
      try {
        client.ws.ping();
      } catch {
        // ignore
      }
    }
  }, HEARTBEAT_INTERVAL_MS);

  wss.on('close', () => {
    clearInterval(heartbeatTimer);
  });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/ws', `http://${req.headers.host ?? 'localhost'}`);

    // Security policy: never accept bearer/ID tokens via URL query strings
    if (url.searchParams.has('token')) {
      ws.close(4400, 'Authentication token must not be passed in URL query string');
      return;
    }

    let authenticatedClient: ConnectedClient | null = null;
    let authenticating = false;

    const authTimeout = setTimeout(() => {
      if (!authenticatedClient) {
        ws.close(4401, 'Authentication timeout');
      }
    }, AUTH_HANDSHAKE_TIMEOUT_MS);

    ws.on('pong', () => {
      if (authenticatedClient) {
        authenticatedClient.isAlive = true;
      }
    });

    ws.on('message', async (raw) => {
      try {
        const parsed = JSON.parse(String(raw)) as {
          type?: string;
          token?: string;
          preview?: string | number | null;
          channelId?: number;
          isTyping?: boolean;
        };

        // Step 1: First-frame authentication handshake
        if (!authenticatedClient) {
          if (authenticating) return;
          if (parsed.type !== 'auth' || typeof parsed.token !== 'string' || !parsed.token.trim()) {
            clearTimeout(authTimeout);
            ws.close(4401, 'First WebSocket frame must be a valid auth message');
            return;
          }

          authenticating = true;
          try {
            const previewStr =
              parsed.preview !== undefined && parsed.preview !== null
                ? String(parsed.preview)
                : null;

            const actor = options?.verifyToken
              ? await options.verifyToken(parsed.token.trim(), previewStr)
              : await resolveActorFromToken(
                  await adminAuth.verifyIdToken(parsed.token.trim()),
                  previewStr,
                );

            clearTimeout(authTimeout);
            if (ws.readyState !== WebSocket.OPEN) return;

            const client: ConnectedClient = {
              ws,
              actor,
              activeChannelId: null,
              isAlive: true,
            };
            authenticatedClient = client;
            clients.add(client);

            ws.send(
              JSON.stringify({
                type: 'connected',
                payload: {
                  memberId: actor.effectiveMemberId,
                  onlineMemberIds: getOnlineMemberIds(actor.organizationId),
                },
                timestamp: new Date().toISOString(),
              }),
            );

            broadcastToOrganization(actor.organizationId, {
              type: 'presence:updated',
              payload: {
                onlineMemberIds: getOnlineMemberIds(actor.organizationId),
              },
            });
          } catch (error) {
            clearTimeout(authTimeout);
            console.error('WebSocket authentication failed:', error);
            ws.close(4401, 'Authentication failed');
          } finally {
            authenticating = false;
          }
          return;
        }

        // Step 2: Authenticated real-time channel & typing events (deny-by-default membership enforcement)
        const actor = authenticatedClient.actor;
        if (parsed.type === 'ping') {
          authenticatedClient.isAlive = true;
          ws.send(
            JSON.stringify({
              type: 'pong',
              payload: {},
              timestamp: new Date().toISOString(),
            }),
          );
          return;
        }

        if (parsed.type === 'channel:join' && Number.isInteger(parsed.channelId)) {
          const channelId = Number(parsed.channelId);
          if (!hasPermission(actor, 'chat:read')) return;
          const access = await getActorChannelMembership(actor, channelId);
          if (!access.exists || !access.isMember) return;
          authenticatedClient.activeChannelId = channelId;
        } else if (parsed.type === 'typing' && Number.isInteger(parsed.channelId)) {
          const channelId = Number(parsed.channelId);
          if (!hasPermission(actor, 'chat:write')) return;
          const access = await getActorChannelMembership(actor, channelId);
          if (!access.exists || !access.isMember || !access.canWrite) return;

          await broadcastToChannel(actor.organizationId, channelId, {
            type: 'typing:updated',
            payload: {
              channelId,
              memberId: actor.effectiveMemberId,
              memberName: actor.effectiveName,
              isTyping: Boolean(parsed.isTyping),
            },
          });
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (authenticatedClient) {
        const orgId = authenticatedClient.actor.organizationId;
        clients.delete(authenticatedClient);
        authenticatedClient = null;
        broadcastToOrganization(orgId, {
          type: 'presence:updated',
          payload: {
            onlineMemberIds: getOnlineMemberIds(orgId),
          },
        });
      }
    });
  });

  return wss;
}
