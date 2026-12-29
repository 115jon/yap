/**
 * Social Service — friends, DMs, invites, and server joining.
 */

import { ServiceError } from "@/lib/service-error";
import { asShownToOthers } from "@/lib/shown-status";
import type { D1Database } from "@cloudflare/workers-types";
import type { BroadcastDescriptor } from "./server.service";
import {
  blockBetween,
  blockRefusal,
  BLOCK_ERROR,
  type BlockState,
} from "./block.service";
import { dmNotAcceptingRefusal, newDmRefusedBy } from "./dm-permission.service";
import { recordServerJoin } from "./profile-activity.service";

// ─── listRelationships ───────────────────────────────────────────────────────

/** One entry of the friends list: the other user and the relationship. */
export type Relationship = {
  user: Record<string, unknown>;
  type: number;
  created_at: unknown;
};

export async function listRelationships(
  db: D1Database,
  userId: string,
): Promise<Relationship[]> {
  return parseRelationships(await relationshipsStatement(db, userId).all());
}

/** The statement `listRelationships` runs, for a batch of the caller's own. */
export function relationshipsStatement(
  db: D1Database,
  userId: string,
): D1PreparedStatement {
  return db
    .prepare(
      `SELECT r.target_user_id, r.type, r.created_at,
              u.username, u.display_name, u.avatar_url, u.avatar_display, u.status, u.custom_status
       FROM relationships r
       JOIN users u ON u.id = r.target_user_id
       WHERE r.user_id = ?
       ORDER BY r.created_at DESC`,
    )
    .bind(userId);
}

/** What `relationshipsStatement` found. */
export function parseRelationships(
  result: D1Result<unknown> | undefined,
): Relationship[] {
  const results = (result?.results ?? []) as Record<string, unknown>[];
  return results.map((row: Record<string, unknown>) => ({
    user: asShownToOthers({
      id: row.target_user_id,
      username: row.username,
      display_name: row.display_name ?? null,
      avatar_url: row.avatar_url,
      avatar_display: row.avatar_display,
      status: row.status,
      custom_status: row.custom_status,
    }),
    type: row.type as number,
    created_at: row.created_at,
  }));
}

// ─── sendFriendRequest ───────────────────────────────────────────────────────

export async function sendFriendRequest(
  db: D1Database,
  userId: string,
  targetUsername: string,
): Promise<{
  user: Record<string, unknown>;
  type: number;
  broadcasts: BroadcastDescriptor[];
}> {
  const target = asShownToOthers(
    await db
      .prepare(
        `SELECT id, username, display_name, avatar_url, avatar_display, status, custom_status FROM users WHERE username = ?`,
      )
      .bind(targetUsername.trim())
      .first<Record<string, unknown>>(),
  );

  if (!target) {
    throw ServiceError.notFound("User not found");
  }

  if (target.id === userId) {
    throw ServiceError.badRequest("Cannot friend yourself");
  }

  // A block either way refuses the request (the blocked side cannot even
  // leave a pending row behind for the blocker). The block may name an
  // account purged and signed up again with the same id (migration 046).
  const block = await blockBetween(db, userId, target.id as string);
  if (block) throw friendBlockRefusal(block);

  // Check existing relationship
  const existing = (await db
    .prepare(
      `SELECT type FROM relationships WHERE user_id = ? AND target_user_id = ?`,
    )
    .bind(userId, target.id)
    .first()) as { type: number } | null;

  if (existing) {
    if (existing.type === 0) throw ServiceError.conflict("Already friends");
    if (existing.type === 3)
      throw ServiceError.conflict("Request already sent");

    if (existing.type === 2) {
      // They sent us a request — auto-accept
      const now = new Date().toISOString();
      const accepted = await acceptPendingRequest(
        db,
        userId,
        target.id as string,
        now,
      );
      if (!accepted) await throwRequestGone(db, userId, target.id as string);
      return {
        user: {
          id: target.id,
          username: target.username,
          display_name: target.display_name ?? null,
          avatar_url: target.avatar_url,
          avatar_display: target.avatar_display,
          status: target.status,
          custom_status: target.custom_status,
        },
        type: 0,
        broadcasts: [],
      };
    }
  }

  // Create pending relationships
  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT INTO relationships (user_id, target_user_id, type, created_at, updated_at)
         VALUES (?, ?, 3, ?, ?)`,
      )
      .bind(userId, target.id as string, now, now),
    db
      .prepare(
        `INSERT INTO relationships (user_id, target_user_id, type, created_at, updated_at)
         VALUES (?, ?, 2, ?, ?)`,
      )
      .bind(target.id as string, userId, now, now),
  ]);

  // Fetch current user for broadcasts
  const currentUser = asShownToOthers(
    await db
      .prepare(
        `SELECT id, username, display_name, avatar_url, avatar_display, status, custom_status FROM users WHERE id = ?`,
      )
      .bind(userId)
      .first(),
  );

  return {
    user: {
      id: target.id,
      username: target.username,
      display_name: target.display_name ?? null,
      avatar_url: target.avatar_url,
      avatar_display: target.avatar_display,
      status: target.status,
      custom_status: target.custom_status,
    },
    type: 3,
    broadcasts: [
      {
        type: "user",
        target: target.id as string,
        event: "RELATIONSHIP_ADD",
        data: { user: currentUser, type: 2, created_at: now },
      },
      {
        type: "user",
        target: userId,
        event: "RELATIONSHIP_ADD",
        data: { user: target, type: 3, created_at: now },
      },
    ],
  };
}

// ─── acceptFriendRequest ────────────────────────────────────────────────────

/** A friend request refused over a block, worded for the side asking. */
function friendBlockRefusal(block: BlockState): ServiceError {
  return block === "you_blocked"
    ? ServiceError.conflict(
        "You blocked this user. Unblock to send a friend request.",
        BLOCK_ERROR.youBlocked,
      )
    : ServiceError.forbidden(
        "You can't send this user a friend request.",
        BLOCK_ERROR.blockedYou,
      );
}

/**
 * Turns `requesterId`'s pending request to `userId` into a friendship both
 * ways: `userId`'s incoming row (type 2) and the requester's outgoing one
 * (type 3). Both change or neither does, so a block made after the caller
 * read the request (the blocker's row is type 1, the other row is gone)
 * stays a block. True when it became a friendship.
 */
async function acceptPendingRequest(
  db: D1Database,
  userId: string,
  requesterId: string,
  now: string,
): Promise<boolean> {
  const [incoming] = await db.batch([
    db
      .prepare(
        `UPDATE relationships SET type = 0, updated_at = ?
          WHERE user_id = ? AND target_user_id = ? AND type = 2
            AND EXISTS (SELECT 1 FROM relationships
                         WHERE user_id = ? AND target_user_id = ? AND type = 3)`,
      )
      .bind(now, userId, requesterId, requesterId, userId),
    // Runs after the first in the same transaction: our row is a
    // friendship only if the first statement changed it.
    db
      .prepare(
        `UPDATE relationships SET type = 0, updated_at = ?
          WHERE user_id = ? AND target_user_id = ? AND type = 3
            AND EXISTS (SELECT 1 FROM relationships
                         WHERE user_id = ? AND target_user_id = ? AND type = 0)`,
      )
      .bind(now, requesterId, userId, userId, requesterId),
  ]);
  return Number(incoming?.meta?.changes ?? 0) > 0;
}

/** The pending request went away before it was accepted: say why. */
async function throwRequestGone(
  db: D1Database,
  userId: string,
  requesterId: string,
): Promise<never> {
  const block = await blockBetween(db, userId, requesterId);
  if (block) throw friendBlockRefusal(block);
  throw ServiceError.notFound("No pending request");
}

export async function acceptFriendRequest(
  db: D1Database,
  userId: string,
  targetUserId: string,
): Promise<{ type: number; broadcasts: BroadcastDescriptor[] }> {
  const pending = await db
    .prepare(
      `SELECT 1 FROM relationships WHERE user_id = ? AND target_user_id = ? AND type = 2`,
    )
    .bind(userId, targetUserId)
    .first();

  if (!pending) {
    throw ServiceError.notFound("No pending request");
  }

  const now = new Date().toISOString();
  if (!(await acceptPendingRequest(db, userId, targetUserId, now))) {
    await throwRequestGone(db, userId, targetUserId);
  }

  const userA = asShownToOthers(
    await db
      .prepare(
        `SELECT id, username, display_name, avatar_url, avatar_display, status, custom_status FROM users WHERE id = ?`,
      )
      .bind(userId)
      .first(),
  );
  const userB = asShownToOthers(
    await db
      .prepare(
        `SELECT id, username, display_name, avatar_url, avatar_display, status, custom_status FROM users WHERE id = ?`,
      )
      .bind(targetUserId)
      .first(),
  );

  return {
    type: 0,
    broadcasts: [
      {
        type: "user",
        target: userId,
        event: "RELATIONSHIP_ADD",
        data: { user: userB, type: 0, created_at: now },
      },
      {
        type: "user",
        target: targetUserId,
        event: "RELATIONSHIP_ADD",
        data: { user: userA, type: 0, created_at: now },
      },
    ],
  };
}

// ─── blockUser ───────────────────────────────────────────────────────────────

export async function blockUser(
  db: D1Database,
  userId: string,
  targetUserId: string,
): Promise<{ type: number; broadcasts: BroadcastDescriptor[] }> {
  if (targetUserId === userId) {
    throw ServiceError.badRequest("Cannot block yourself");
  }
  const now = new Date().toISOString();

  // Their side of a friendship or request goes; their own block of us
  // stays (both can block each other, and each unblocks on their own).
  const [, reverse] = await db.batch([
    db
      .prepare(
        `INSERT OR REPLACE INTO relationships (user_id, target_user_id, type, created_at, updated_at)
         VALUES (?, ?, 1, ?, ?)`,
      )
      .bind(userId, targetUserId, now, now),
    db
      .prepare(
        `DELETE FROM relationships WHERE user_id = ? AND target_user_id = ? AND type != 1`,
      )
      .bind(targetUserId, userId),
  ]);

  const userB = asShownToOthers(
    await db
      .prepare(
        `SELECT id, username, display_name, avatar_url, avatar_display, status, custom_status FROM users WHERE id = ?`,
      )
      .bind(targetUserId)
      .first(),
  );

  const broadcasts: BroadcastDescriptor[] = [
    {
      type: "user",
      target: userId,
      event: "RELATIONSHIP_ADD",
      data: { user: userB, type: 1, created_at: now },
    },
  ];
  if (Number(reverse?.meta?.changes ?? 0) > 0) {
    broadcasts.push({
      type: "user",
      target: targetUserId,
      event: "RELATIONSHIP_REMOVE",
      data: { user_id: userId },
    });
  }
  return { type: 1, broadcasts };
}

// ─── removeRelationship ──────────────────────────────────────────────────────

export async function removeRelationship(
  db: D1Database,
  userId: string,
  targetUserId: string,
): Promise<{ broadcasts: BroadcastDescriptor[] }> {
  // Unfriending, cancelling and unblocking clear our row and their side of a
  // friendship or request, never their block of us: a blocked user cannot
  // lift a block by "removing" the blocker.
  const [, reverse] = await db.batch([
    db
      .prepare(
        `DELETE FROM relationships WHERE user_id = ? AND target_user_id = ?`,
      )
      .bind(userId, targetUserId),
    db
      .prepare(
        `DELETE FROM relationships WHERE user_id = ? AND target_user_id = ? AND type != 1`,
      )
      .bind(targetUserId, userId),
  ]);

  const broadcasts: BroadcastDescriptor[] = [
    {
      type: "user",
      target: userId,
      event: "RELATIONSHIP_REMOVE",
      data: { user_id: targetUserId },
    },
  ];
  if (Number(reverse?.meta?.changes ?? 0) > 0) {
    broadcasts.push({
      type: "user",
      target: targetUserId,
      event: "RELATIONSHIP_REMOVE",
      data: { user_id: userId },
    });
  }
  return { broadcasts };
}

// ─── listDMs ─────────────────────────────────────────────────────────────────

/** One DM in the list: the channel and the other person in it. */
export type DirectMessage = {
  id: unknown;
  channel_type: string;
  name: unknown;
  created_at: unknown;
  recipient: Record<string, unknown>;
};

export async function listDMs(
  db: D1Database,
  userId: string,
): Promise<DirectMessage[]> {
  return parseDMs(await dmListStatement(db, userId).all());
}

/** The statement `listDMs` runs, for a batch of the caller's own. */
export function dmListStatement(
  db: D1Database,
  userId: string,
): D1PreparedStatement {
  return db
    .prepare(
      `SELECT c.id, c.name, c.channel_type, c.created_at,
              other.user_id as other_user_id,
              u.username as other_username,
              u.display_name as other_display_name,
              u.avatar_url as other_avatar_url,
              u.avatar_display as other_avatar_display,
              u.status as other_status,
              u.custom_status as other_custom_status
       FROM dm_recipients me
       JOIN channels c ON c.id = me.channel_id AND c.channel_type = 'dm'
       JOIN dm_recipients other ON other.channel_id = c.id AND other.user_id != ?
       JOIN users u ON u.id = other.user_id
       WHERE me.user_id = ?
       ORDER BY c.created_at DESC`,
    )
    .bind(userId, userId);
}

/** What `dmListStatement` found. */
export function parseDMs(
  result: D1Result<unknown> | undefined,
): DirectMessage[] {
  const results = (result?.results ?? []) as Record<string, unknown>[];
  return results.map((row: Record<string, unknown>) => ({
    id: row.id,
    channel_type: "dm" as const,
    name: row.other_display_name ?? row.other_username,
    created_at: row.created_at,
    recipient: asShownToOthers({
      id: row.other_user_id,
      username: row.other_username,
      display_name: row.other_display_name ?? null,
      avatar_url: row.other_avatar_url,
      avatar_display: row.other_avatar_display,
      status: row.other_status,
      custom_status: row.other_custom_status,
    }),
  }));
}

/** The ids of every DM channel the user is in, whoever else is in it. */
export function dmChannelIdsStatement(
  db: D1Database,
  userId: string,
): D1PreparedStatement {
  return db
    .prepare(`SELECT channel_id FROM dm_recipients WHERE user_id = ?`)
    .bind(userId);
}

// ─── getOrCreateDM ───────────────────────────────────────────────────────────

export async function getOrCreateDM(
  db: D1Database,
  userId: string,
  targetUserId: string,
): Promise<{
  isNew: boolean;
  dm: Record<string, unknown>;
  broadcasts?: BroadcastDescriptor[];
}> {
  if (targetUserId === userId) {
    throw ServiceError.badRequest("Cannot DM yourself");
  }

  const targetRow = (await db
    .prepare(
      `SELECT id, username, display_name, avatar_url, avatar_display, status, custom_status, dm_permission FROM users WHERE id = ?`,
    )
    .bind(targetUserId)
    .first()) as Record<string, unknown> | null;

  if (!targetRow) {
    throw ServiceError.notFound("User not found");
  }
  // Their "who can DM you" setting is theirs alone: it never goes out.
  const { dm_permission: targetDmPermission, ...target } =
    asShownToOthers(targetRow);

  // Check existing DM
  const existing = await db
    .prepare(
      `SELECT c.id FROM dm_recipients a
       JOIN dm_recipients b ON a.channel_id = b.channel_id
       JOIN channels c ON c.id = a.channel_id AND c.channel_type = 'dm'
       WHERE a.user_id = ? AND b.user_id = ?`,
    )
    .bind(userId, targetUserId)
    .first();

  if (existing) {
    return {
      isNew: false,
      dm: {
        id: existing.id,
        channel_type: "dm",
        name: target.display_name ?? target.username,
        created_at: null,
        recipient: target,
      },
    };
  }

  // A block either way stops a new DM (an existing one still opens, to read).
  const block = await blockBetween(db, userId, targetUserId);
  if (block) throw blockRefusal(block);
  // Then their "who can DM you" setting (dm-permission.service.ts).
  const refusedBy = await newDmRefusedBy(db, userId, {
    ...target,
    id: targetUserId,
    dm_permission: targetDmPermission,
  });
  if (refusedBy) throw dmNotAcceptingRefusal(refusedBy);

  // Create new DM
  const channelId = crypto.randomUUID();
  const now = new Date().toISOString();

  await db.batch([
    db
      .prepare(
        `INSERT INTO channels (id, server_id, name, channel_type, position, created_at)
         VALUES (?, NULL, ?, 'dm', 0, ?)`,
      )
      .bind(channelId, `DM-${userId}-${targetUserId}`, now),
    db
      .prepare(`INSERT INTO dm_recipients (channel_id, user_id) VALUES (?, ?)`)
      .bind(channelId, userId),
    db
      .prepare(`INSERT INTO dm_recipients (channel_id, user_id) VALUES (?, ?)`)
      .bind(channelId, targetUserId),
  ]);

  const currentUser = asShownToOthers(
    await db
      .prepare(
        `SELECT id, username, display_name, avatar_url, avatar_display, status, custom_status FROM users WHERE id = ?`,
      )
      .bind(userId)
      .first(),
  );

  return {
    isNew: true,
    dm: {
      id: channelId,
      channel_type: "dm",
      name: target.display_name ?? target.username,
      created_at: now,
      recipient: target,
    },
    broadcasts: [
      {
        type: "user",
        target: userId,
        event: "DM_CHANNEL_CREATE",
        data: {
          id: channelId,
          channel_type: "dm",
          name: target.display_name ?? target.username,
          created_at: now,
          recipient: target,
        },
      },
      {
        type: "user",
        target: targetUserId,
        event: "DM_CHANNEL_CREATE",
        data: {
          id: channelId,
          channel_type: "dm",
          name:
            (currentUser as Record<string, unknown>)?.display_name ??
            (currentUser as Record<string, unknown>)?.username ??
            "Unknown",
          created_at: now,
          recipient: {
            id: userId,
            username:
              (currentUser as Record<string, unknown>)?.username ?? "Unknown",
            display_name:
              (currentUser as Record<string, unknown>)?.display_name ?? null,
            avatar_url:
              (currentUser as Record<string, unknown>)?.avatar_url ?? null,
            avatar_display:
              (currentUser as Record<string, unknown>)?.avatar_display ?? null,
            status:
              (currentUser as Record<string, unknown>)?.status ?? "online",
            custom_status:
              (currentUser as Record<string, unknown>)?.custom_status ?? null,
          },
        },
      },
    ],
  };
}

// ─── createInvite ────────────────────────────────────────────────────────────

export async function createInvite(
  db: D1Database,
  serverId: string,
  userId: string,
  options: {
    channel_id?: string;
    max_uses?: number;
    max_age?: number;
    temporary?: boolean;
  },
): Promise<{
  code: string;
  expires_at: string | null;
  channel_id: string | null;
}> {
  const code = crypto.randomUUID().split("-")[0];
  const now = new Date().toISOString();

  const expiresAt =
    options.max_age && options.max_age > 0
      ? new Date(Date.now() + options.max_age * 1000).toISOString()
      : null;

  await db
    .prepare(
      `INSERT INTO invites (code, server_id, channel_id, inviter_id, max_uses, temporary, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      code,
      serverId,
      options.channel_id ?? null,
      userId,
      options.max_uses ?? null,
      options.temporary ? 1 : 0,
      expiresAt,
      now,
    )
    .run();

  return {
    code,
    expires_at: expiresAt,
    channel_id: options.channel_id ?? null,
  };
}

// ─── listInvites ─────────────────────────────────────────────────────────────

export async function listInvites(
  db: D1Database,
  serverId: string,
  showAll: boolean,
): Promise<Record<string, unknown>[]> {
  let query = `
    SELECT i.*,
           c.name AS channel_name
    FROM invites i
    LEFT JOIN channels c ON c.id = i.channel_id
    WHERE i.server_id = ?`;

  if (!showAll) {
    query += `
      AND (i.expires_at IS NULL OR i.expires_at > datetime('now'))
      AND (i.max_uses IS NULL OR i.max_uses = 0 OR i.uses < i.max_uses)`;
  }

  query += `\n    ORDER BY i.created_at DESC`;

  const { results } = await db.prepare(query).bind(serverId).all();
  return results ?? [];
}

// ─── joinServer ──────────────────────────────────────────────────────────────

export async function joinServer(
  db: D1Database,
  code: string,
  userId: string,
  username: string,
  avatarUrl: string | null,
  displayName?: string | null,
): Promise<{
  joined?: boolean;
  already_member?: boolean;
  server: Record<string, unknown> | null;
  broadcasts?: BroadcastDescriptor[];
}> {
  const invite = (await db
    .prepare(`SELECT * FROM invites WHERE code = ?`)
    .bind(code)
    .first()) as {
    code: string;
    server_id: string;
    channel_id: string | null;
    max_uses: number | null;
    uses: number;
    temporary: number;
    expires_at: string | null;
  } | null;

  if (!invite) {
    throw ServiceError.notFound("Invalid invite");
  }

  const server = (await db
    .prepare(`SELECT * FROM servers WHERE id = ?`)
    .bind(invite.server_id)
    .first()) as Record<string, unknown> | null;

  if ((server as { invites_paused?: number })?.invites_paused) {
    throw ServiceError.forbidden(
      "Invites are currently paused for this server",
    );
  }

  if (invite.expires_at && new Date(invite.expires_at) < new Date()) {
    throw ServiceError.badRequest("Invite expired");
  }

  if (invite.max_uses && invite.uses >= invite.max_uses) {
    throw ServiceError.badRequest("Invite has reached max uses");
  }

  // Check if already a member
  const existing = await db
    .prepare(`SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ?`)
    .bind(invite.server_id, userId)
    .first();

  if (existing) {
    return {
      already_member: true,
      server,
    };
  }

  // Check if banned
  const banned = await db
    .prepare(`SELECT 1 FROM server_bans WHERE server_id = ? AND user_id = ?`)
    .bind(invite.server_id, userId)
    .first();

  if (banned) {
    throw ServiceError.forbidden("You are banned from this server");
  }

  // Get @everyone role
  const everyoneRole = (await db
    .prepare(`SELECT * FROM roles WHERE server_id = ? AND is_default = 1`)
    .bind(invite.server_id)
    .first()) as Record<string, unknown> | null;

  if (!everyoneRole) {
    throw ServiceError.badRequest("Server missing @everyone role");
  }

  const now = new Date().toISOString();

  await db.batch([
    db
      .prepare(
        `INSERT INTO server_members (server_id, user_id, joined_at)
         VALUES (?, ?, ?)`,
      )
      .bind(invite.server_id, userId, now),
    db
      .prepare(
        `INSERT INTO member_roles (server_id, user_id, role_id)
         VALUES (?, ?, ?)`,
      )
      .bind(invite.server_id, userId, everyoneRole.id),
    db.prepare(`UPDATE invites SET uses = uses + 1 WHERE code = ?`).bind(code),
  ]);
  // "Joined <server>" on the profile Activity timeline; never fails the join.
  await recordServerJoin(db, userId, invite.server_id, now);

  return {
    joined: true,
    server,
    broadcasts: [
      {
        type: "user",
        target: userId,
        event: "USER_SERVERS_UPDATE",
        data: {
          action: "upsert",
          server,
        },
      },
      {
        type: "server",
        target: invite.server_id,
        event: "GUILD_MEMBER_ADD",
        data: {
          server_id: invite.server_id,
          user: {
            id: userId,
            username,
            display_name: displayName ?? null,
            avatar_url: avatarUrl,
            status: "online",
          },
          roles: [
            {
              ...everyoneRole,
              is_default: everyoneRole.is_default === 1,
            },
          ],
        },
      },
      {
        type: "server",
        target: invite.server_id,
        event: "INVITE_UPDATED",
        data: {
          server_id: invite.server_id,
          code: invite.code,
          uses: invite.uses + 1,
        },
      },
    ],
  };
}

// ─── revokeInvite ────────────────────────────────────────────────────────────

export async function revokeInvite(
  db: D1Database,
  serverId: string,
  code: string,
): Promise<void> {
  const invite = await db
    .prepare(`SELECT code FROM invites WHERE code = ? AND server_id = ?`)
    .bind(code, serverId)
    .first();

  if (!invite) {
    throw ServiceError.notFound("Invite not found");
  }

  await db.prepare(`DELETE FROM invites WHERE code = ?`).bind(code).run();
}

// ─── getInviteInfo ───────────────────────────────────────────────────────────

export interface InviteInfo {
  code: string;
  server: {
    id: string;
    name: string;
    icon_url: string | null;
    member_count: number;
  };
  inviter: {
    username: string;
    display_name: string | null;
    avatar_url: string | null;
  };
}

export async function getInviteInfo(
  db: D1Database,
  code: string,
): Promise<InviteInfo> {
  const invite = await db
    .prepare(
      `SELECT i.code, i.server_id, i.expires_at, i.max_uses, i.uses,
              s.name AS server_name, s.icon_url AS server_icon,
              u.username AS inviter_name, u.display_name AS inviter_display_name, u.avatar_url AS inviter_avatar,
              (SELECT COUNT(*) FROM server_members WHERE server_id = i.server_id) AS member_count
       FROM invites i
       JOIN servers s ON s.id = i.server_id
       JOIN users u ON u.id = i.inviter_id
       WHERE i.code = ?`,
    )
    .bind(code)
    .first<{
      code: string;
      server_id: string;
      expires_at: string | null;
      max_uses: number | null;
      uses: number;
      server_name: string;
      server_icon: string | null;
      inviter_name: string;
      inviter_display_name: string | null;
      inviter_avatar: string | null;
      member_count: number;
    }>();

  if (!invite) {
    throw ServiceError.notFound("Invite not found or expired");
  }

  if (invite.expires_at && new Date(invite.expires_at) < new Date()) {
    throw new ServiceError("Invite has expired", 410);
  }

  if (invite.max_uses && invite.uses >= invite.max_uses) {
    throw new ServiceError("Invite has reached maximum uses", 410);
  }

  return {
    code: invite.code,
    server: {
      id: invite.server_id,
      name: invite.server_name,
      icon_url: invite.server_icon,
      member_count: invite.member_count,
    },
    inviter: {
      username: invite.inviter_name,
      display_name: invite.inviter_display_name ?? null,
      avatar_url: invite.inviter_avatar,
    },
  };
}
