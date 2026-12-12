/**
 * The reads `GET /api/servers`, `/api/servers/:id/channels` and
 * `/api/servers/:id/members` answer with, as functions of a database, so
 * `/api/bootstrap` returns exactly what those routes return. The routes keep
 * their own auth and membership answers; these are what comes after.
 */

import { cacheFetch, CacheKey, CacheTTL } from "@/lib/cache";
import {
  getVisibleChannels,
  loadServerVisibility,
  type ServerVisibility,
} from "@/lib/require-permission";
import { ServiceError } from "@/lib/service-error";
import { listServerChannels } from "@/services/channel.service";
import {
  listServerMembers,
  listUserServers,
  normalizeServerRecord,
} from "@/services/server.service";
import type { D1Database } from "@cloudflare/workers-types";

/** The servers the user is in, as `GET /api/servers` lists them. */
export async function fetchUserServers(db: D1Database, userId: string) {
  const servers = await cacheFetch(
    CacheKey.userServers(userId),
    CacheTTL.USER_SERVERS,
    () => listUserServers(db, userId),
  );
  return servers.map(normalizeServerRecord);
}

/** A real read of the membership, never the cached server list. */
export async function isServerMember(
  db: D1Database,
  serverId: string,
  userId: string,
): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ?`)
    .bind(serverId, userId)
    .first();
  return row !== null;
}

/**
 * The server's channel tree as the user may see it. Members only. Membership,
 * roles and overrides come from one D1 batch (`loadServerVisibility`); pass
 * `visibility` when the caller already loaded it.
 */
export async function fetchVisibleChannels(
  db: D1Database,
  serverId: string,
  userId: string,
  visibility?: ServerVisibility,
) {
  const data = await cacheFetch(
    CacheKey.serverChannels(serverId),
    CacheTTL.SERVER_CHANNELS,
    () => listServerChannels(db, serverId),
  );
  const channels = await getVisibleChannels(
    serverId,
    userId,
    data.channels,
    visibility ?? (await loadServerVisibility(db, serverId, userId)),
    db,
  );
  return { categories: data.categories, channels };
}

/**
 * The server's members with their live presence. Members only. Throws a 500
 * `ServiceError` when the presence read fails.
 */
export async function fetchServerMembers(db: D1Database, serverId: string) {
  const members = await cacheFetch(
    CacheKey.serverMembers(serverId),
    CacheTTL.SERVER_MEMBERS,
    () => listServerMembers(db, serverId),
  );

  let presenceRows: Array<Record<string, unknown>>;
  try {
    const result = await db
      .prepare(
        `SELECT sm.user_id, u.status, u.custom_status
           FROM server_members sm
           LEFT JOIN users u ON u.id = sm.user_id
          WHERE sm.server_id = ?`,
      )
      .bind(serverId)
      .all();
    presenceRows = (result.results ?? []) as Array<Record<string, unknown>>;
  } catch {
    throw new ServiceError("Failed to load member presence", 500);
  }

  const freshPresence = new Map(
    presenceRows.map((row) => [row.user_id as string, row]),
  );
  return members.map((member) => {
    const presence = freshPresence.get(String(member.user.id));
    return {
      ...member,
      user: {
        ...member.user,
        status: (presence?.status as string) ?? "online",
        custom_status: presence?.custom_status ?? null,
      },
    };
  });
}
