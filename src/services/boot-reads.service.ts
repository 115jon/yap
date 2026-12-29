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
import { dmChannelIdsStatement } from "@/services/social.service";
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
export function fetchServerMembers(
  db: D1Database,
  serverId: string,
  viewerId: string,
) {
  return listServerMembers(db, serverId, viewerId, { defaultStatus: "online" });
}

/**
 * The trees of EVERY server the user is in, as four statements that need no
 * server list first: the categories and channels of each, and the user's
 * roles and channel overrides in each. `parseServerTrees` reads their
 * results, one `ServerChannels` per server, as `fetchVisibleChannels` would
 * have answered for it.
 */
export function serverTreesStatements(
  db: D1Database,
  userId: string,
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `SELECT cat.* FROM server_members sm
         JOIN categories cat ON cat.server_id = sm.server_id
         WHERE sm.user_id = ?
         ORDER BY cat.rank ASC`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT ch.* FROM server_members sm
         JOIN channels ch ON ch.server_id = sm.server_id
         WHERE sm.user_id = ?
         ORDER BY ch.position ASC`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT sm.server_id AS server_id, r.id, r.permissions, r.position, r.is_default
         FROM server_members sm
         JOIN member_roles mr ON mr.server_id = sm.server_id AND mr.user_id = sm.user_id
         JOIN roles r ON r.id = mr.role_id
         WHERE sm.user_id = ?`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT c.server_id AS server_id, co.channel_id, co.target_id, co.target_type, co.allow, co.deny
         FROM server_members sm
         JOIN channels c ON c.server_id = sm.server_id
         JOIN channel_permission_overrides co ON co.channel_id = c.id
         WHERE sm.user_id = ?1
           AND (
             (co.target_type = 'user' AND co.target_id = ?1) OR
             (co.target_type = 'role' AND co.target_id IN (
               SELECT mr.role_id FROM member_roles mr
               WHERE mr.server_id = sm.server_id AND mr.user_id = ?1
             ))
           )`,
      )
      .bind(userId),
  ];
}

function groupByServer(
  result: D1Result<unknown> | undefined,
): Map<string, Record<string, unknown>[]> {
  const byServer = new Map<string, Record<string, unknown>[]>();
  for (const row of (result?.results ?? []) as Record<string, unknown>[]) {
    const serverId = row.server_id;
    if (typeof serverId !== "string") continue;
    const rows = byServer.get(serverId);
    if (rows) rows.push(row);
    else byServer.set(serverId, [row]);
  }
  return byServer;
}

/**
 * What `serverTreesStatements` found, for each of `serverIds` (the servers
 * the user is in): the tree as the user may see it.
 */
export async function parseServerTrees(
  db: D1Database,
  userId: string,
  results: ReadonlyArray<D1Result<unknown>>,
  serverIds: readonly string[],
): Promise<Map<string, ServerChannels>> {
  const [categories, channels, roles, overrides] = results.map(groupByServer);
  const trees = new Map<string, ServerChannels>();
  for (const serverId of serverIds) {
    const visibility = parseServerVisibility([
      { results: [{ present: 1 }] } as D1Result<unknown>,
      { results: roles?.get(serverId) ?? [] } as D1Result<unknown>,
      { results: overrides?.get(serverId) ?? [] } as D1Result<unknown>,
    ]);
    const tree = parseChannelTree([
      { results: categories?.get(serverId) ?? [] } as D1Result<unknown>,
      { results: channels?.get(serverId) ?? [] } as D1Result<unknown>,
    ]);
    trees.set(serverId, {
      isMember: true,
      categories: tree.categories,
      channels: await getVisibleChannels(
        serverId,
        userId,
        tree.channels,
        visibility,
        db,
      ),
    });
  }
  return trees;
}

/**
 * The channels the caller can read: those of their trees (which already hold
 * only what their roles and overrides let them see) and every DM they are in
 * (`dmChannelIdsStatement`'s result). The same set `visibleChannelIds` finds
 * among any channels, from what a batch already read.
 */
export function readableChannelIds(
  trees: ReadonlyMap<string, ServerChannels>,
  dmChannelIds: D1Result<unknown> | undefined,
): Set<string> {
  const readable = new Set<string>();
  for (const tree of trees.values()) {
    for (const channel of tree.channels) readable.add(channel.id);
  }
  for (const row of dmChannelIds?.results ?? []) {
    const id = (row as { channel_id?: unknown }).channel_id;
    if (typeof id === "string") readable.add(id);
  }
  return readable;
}

/**
 * Everything `parseReadableChannels` needs, for a caller that has no trees
 * of its own: the ids of the servers the user is in, the four statements of
 * `serverTreesStatements`, and the user's DM channel ids.
 */
export function readableChannelsStatements(
  db: D1Database,
  userId: string,
): D1PreparedStatement[] {
  return [
    db
      .prepare(`SELECT server_id FROM server_members WHERE user_id = ?`)
      .bind(userId),
    ...serverTreesStatements(db, userId),
    dmChannelIdsStatement(db, userId),
  ];
}

/** The channels the user can read, from `readableChannelsStatements`' results. */
export async function parseReadableChannels(
  db: D1Database,
  userId: string,
  results: ReadonlyArray<D1Result<unknown>>,
): Promise<Set<string>> {
  const serverIds = (
    (results[0]?.results ?? []) as { server_id: string }[]
  ).map((row) => row.server_id);
  const trees = await parseServerTrees(
    db,
    userId,
    results.slice(1, 5),
    serverIds,
  );
  return readableChannelIds(trees, results[5]);
}
