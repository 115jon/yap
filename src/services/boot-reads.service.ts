/**
 * The reads `GET /api/servers`, `/api/servers/:id/channels` and
 * `/api/servers/:id/members` answer with, as functions of a database, so
 * `/api/bootstrap` returns exactly what those routes return, all from D1. The
 * routes keep their own auth and membership answers; these are what comes
 * after.
 */

import {
  getVisibleChannels,
  parseServerVisibility,
  serverVisibilityStatements,
} from "@/lib/require-permission";
import {
  channelTreeStatements,
  parseChannelTree,
} from "@/services/channel.service";
import { listServerMembers, listUserServers } from "@/services/server.service";
import type { D1Database } from "@cloudflare/workers-types";

/** The servers the user is in, as `GET /api/servers` lists them. */
export function fetchUserServers(db: D1Database, userId: string) {
  return listUserServers(db, userId);
}

export type ServerChannels = ReturnType<typeof parseChannelTree> & {
  isMember: boolean;
};

/**
 * The server's channel tree as the user may see it, and whether they are a
 * member (a non-member gets an empty tree). Membership, roles, overrides and
 * the tree come from one D1 batch.
 */
export async function fetchVisibleChannels(
  db: D1Database,
  serverId: string,
  userId: string,
): Promise<ServerChannels> {
  const results = await db.batch([
    ...serverVisibilityStatements(db, serverId, userId),
    ...channelTreeStatements(db, serverId),
  ]);
  const visibility = parseServerVisibility(results.slice(0, 3));
  if (!visibility.isMember) {
    return { isMember: false, categories: [], channels: [] };
  }
  const tree = parseChannelTree(results.slice(3));
  const channels = await getVisibleChannels(
    serverId,
    userId,
    tree.channels,
    visibility,
    db,
  );
  return { isMember: true, categories: tree.categories, channels };
}

/**
 * The server's members with their current presence. Members only; the
 * caller checks membership. A member with no stored status reads as online.
 */
export function fetchServerMembers(db: D1Database, serverId: string) {
  return listServerMembers(db, serverId, { defaultStatus: "online" });
}
