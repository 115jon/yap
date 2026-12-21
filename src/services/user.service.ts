/**
 * User Service — user profile queries and mutations.
 */

import { withPronounsColumn } from "@/lib/ensure-user-profile-schema";
import type { ProfileAssetKind } from "@/lib/profile-assets";
import { ServiceError } from "@/lib/service-error";
import { withVersionedAssetUrl } from "@/lib/versioned-asset-url";
import {
  normalizeAvatarDisplay,
  serializeAvatarDisplay,
  type AvatarDisplay,
} from "@/lib/avatar-display";
import {
  applyProfileThemeDefaults,
  normalizeDisplayNameStyle,
  type DisplayNameStyle,
} from "@/lib/profile-customization";
import type { D1Database } from "@cloudflare/workers-types";
import type { UserBadge } from "@/lib/badges";
import { dmPermissionOf, type DmPermission } from "@/lib/dm-permission";
import type { Entitlement } from "@/lib/entitlements";
import type { PublicConnection } from "@/lib/connections";
import {
  parseReadableChannels,
  readableChannelsStatements,
} from "@/services/boot-reads.service";
import {
  getShownConnections,
  parseShownConnections,
  shownConnectionsStatement,
} from "@/services/connection.service";
import {
  getProfileExtras,
  parseProfileExtras,
  profileExtrasStatements,
} from "@/services/entitlement.service";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface UserProfile {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  avatar_display: AvatarDisplay | null;
  banner_url: string | null;
  banner_content_type: string | null;
  nameplate_url: string | null;
  nameplate_content_type: string | null;
  profile_accent_color: string | null;
  profile_background_color: string | null;
  profile_banner_color: string | null;
  display_name_style: DisplayNameStyle | null;
  theme_preference: string | null;
  theme_sync_enabled: number;
  media_content_filter: string;
  /** "Share my activity": others may see the game this user is playing. */
  share_activity: boolean;
  /** "Voice channel joins": tell me when someone joins a voice channel (default on); only sent to the user. */
  voice_join_notify: boolean;
  /** "Who can DM you" (migration 049); only ever sent to the user. */
  dm_permission: DmPermission;
  updated_at: string | null;
  created_at: string | null;
  bio: string | null;
  pronouns: string | null;
  status: string;
  custom_status: string | null;
  /** The plan (no billing ids); free when there is no entitlement row. */
  entitlement: Entitlement;
  /** Earned badges in display order, Loud included while subscribed. */
  badges: UserBadge[];
  /** Connections with "Show on profile" on (provider, name, URL, avatar). */
  connections: PublicConnection[];
}

type UserProfileRow = Omit<
  UserProfile,
  | "display_name_style"
  | "share_activity"
  | "voice_join_notify"
  | "dm_permission"
  | "entitlement"
  | "badges"
  | "connections"
> & {
  display_name_style: string | null;
  share_activity: number | null;
  voice_join_notify: number | null;
  dm_permission: string | null;
};

export interface MutualInfo {
  userId: string;
  mutualServers: {
    count: number;
    items: Array<{ id: string; name: string; icon_url: string | null }>;
  };
  mutualFriends: {
    count: number;
    items: Array<{
      id: string;
      username: string;
      display_name: string | null;
      avatar_url: string | null;
      avatar_display: AvatarDisplay | null;
    }>;
  };
}

const MAX_PREVIEW = 6;

// ─── getMe ───────────────────────────────────────────────────────────────────

export async function getMe(
  db: D1Database,
  userId: string,
): Promise<UserProfile> {
  return (await getMeWithSoundSettings(db, userId)).profile;
}

/**
 * `getMe` plus the raw stored `sound_settings` of the same row, read in the
 * same round trip. The settings are the user's own: they are kept out of the
 * profile so a caller that serves it to others cannot leak them.
 */
export async function getMeWithSoundSettings(
  db: D1Database,
  userId: string,
): Promise<{ profile: UserProfile; soundSettings: string | null }> {
  // One round trip for the row, the plan, the badges and the connections.
  // A batch fails as a whole, so a database that is missing something one of
  // them reads (the pronouns column, the connections table) is read by the
  // separate reads below, which each cope with that.
  try {
    return parseMe(await db.batch(meStatements(db, userId)));
  } catch (error) {
    if (error instanceof ServiceError) throw error;
  }
  return getMeWithSoundSettingsApart(db, userId);
}

/** The four statements `getMeWithSoundSettings` runs; `parseMe` reads them. */
export function meStatements(
  db: D1Database,
  userId: string,
): D1PreparedStatement[] {
  return [
    db.prepare(SELECT_ME).bind(userId),
    ...profileExtrasStatements(db, userId),
    shownConnectionsStatement(db, userId),
  ];
}

const SELECT_ME = `SELECT id, username, display_name, avatar_url, avatar_display, banner_url, banner_content_type, nameplate_url, nameplate_content_type, profile_accent_color, profile_background_color, profile_banner_color, display_name_style, theme_preference, theme_sync_enabled, media_content_filter, share_activity, voice_join_notify, dm_permission, updated_at, created_at, bio, pronouns, status, custom_status, sound_settings FROM users WHERE id = ?`;

/** What `meStatements` found; not found when there is no such user. */
export function parseMe(results: ReadonlyArray<D1Result<unknown>>): {
  profile: UserProfile;
  soundSettings: string | null;
} {
  const row = (results[0]?.results?.[0] ?? null) as
    | (UserProfileRow & { sound_settings?: string | null })
    | null;
  return meFrom(
    row,
    parseProfileExtras(results.slice(1, 3)),
    parseShownConnections(results[3]),
  );
}

async function getMeWithSoundSettingsApart(
  db: D1Database,
  userId: string,
): Promise<{ profile: UserProfile; soundSettings: string | null }> {
  const [row, extras, connections] = await Promise.all([
    withPronounsColumn(db, () =>
      db
        .prepare(
          `SELECT id, username, display_name, avatar_url, avatar_display, banner_url, banner_content_type, nameplate_url, nameplate_content_type, profile_accent_color, profile_background_color, profile_banner_color, display_name_style, theme_preference, theme_sync_enabled, media_content_filter, share_activity, voice_join_notify, dm_permission, updated_at, created_at, bio, pronouns, status, custom_status, sound_settings FROM users WHERE id = ?`,
        )
        .bind(userId)
        .first<UserProfileRow & { sound_settings?: string | null }>(),
    ),
    getProfileExtras(db, userId),
    getShownConnections(db, userId),
  ]);

  return meFrom(row, extras, connections);
}

function meFrom(
  row: (UserProfileRow & { sound_settings?: string | null }) | null,
  extras: Awaited<ReturnType<typeof getProfileExtras>>,
  connections: PublicConnection[],
): { profile: UserProfile; soundSettings: string | null } {
  if (!row) {
    throw ServiceError.notFound("User not found");
  }

  const { sound_settings: soundSettings = null, ...user } = row;
  const resolvedTheme = applyProfileThemeDefaults(user);

  return {
    profile: {
      ...user,
      profile_accent_color: resolvedTheme.profile_accent_color,
      profile_background_color: resolvedTheme.profile_background_color,
      profile_banner_color: resolvedTheme.profile_banner_color,
      avatar_display: normalizeAvatarDisplay(user.avatar_display),
      display_name_style: normalizeDisplayNameStyle(user.display_name_style),
      share_activity: user.share_activity !== 0,
      voice_join_notify: user.voice_join_notify !== 0,
      dm_permission: dmPermissionOf(user.dm_permission),
      entitlement: extras.entitlement,
      badges: extras.badges,
      connections,
    },
    soundSettings,
  };
}

// ─── getUserProfileMutuals ───────────────────────────────────────────────────

export async function getUserProfileMutuals(
  db: D1Database,
  targetUserId: string,
  currentUserId: string,
): Promise<MutualInfo> {
  const results = await db.batch([
    db
      .prepare(
        `
      SELECT COUNT(*) as count
      FROM server_members sm1
      JOIN server_members sm2 ON sm1.server_id = sm2.server_id
      WHERE sm1.user_id = ? AND sm2.user_id = ?
    `,
      )
      .bind(targetUserId, currentUserId),

    db
      .prepare(
        `
      SELECT s.id, s.name, s.icon_url
      FROM servers s
      JOIN server_members sm1 ON s.id = sm1.server_id
      JOIN server_members sm2 ON s.id = sm2.server_id
      WHERE sm1.user_id = ? AND sm2.user_id = ?
      LIMIT ?
    `,
      )
      .bind(targetUserId, currentUserId, MAX_PREVIEW),

    db
      .prepare(
        `
      SELECT COUNT(*) as count
      FROM relationships r1
      JOIN relationships r2
        ON r1.target_user_id = r2.target_user_id
      WHERE r1.user_id = ? AND r1.type = 0
        AND r2.user_id = ? AND r2.type = 0
    `,
      )
      .bind(targetUserId, currentUserId),

    db
      .prepare(
        `
      SELECT u.id, u.username, u.display_name, u.avatar_url, u.avatar_display
      FROM users u
      JOIN relationships r1 ON u.id = r1.target_user_id
      JOIN relationships r2 ON u.id = r2.target_user_id
      WHERE r1.user_id = ? AND r1.type = 0
        AND r2.user_id = ? AND r2.type = 0
      LIMIT ?
    `,
      )
      .bind(targetUserId, currentUserId, MAX_PREVIEW),
  ]);

  const serverCount = (results[0].results?.[0] as any)?.count || 0;
  const serverItems = (results[1].results as any[]) || [];
  const friendCount = (results[2].results?.[0] as any)?.count || 0;
  const friendItems = (results[3].results as any[]) || [];

  return {
    userId: targetUserId,
    mutualServers: { count: serverCount, items: serverItems },
    mutualFriends: {
      count: friendCount,
      items: friendItems.map((item) => ({
        ...item,
        avatar_display: normalizeAvatarDisplay(item.avatar_display),
      })),
    },
  };
}

// ─── updateAvatarUrl ─────────────────────────────────────────────────────────

export async function updateAvatarUrl(
  db: D1Database,
  userId: string,
  avatarUrl: string,
  avatarDisplay?: AvatarDisplay | null,
): Promise<{
  username: string | null;
  serverIds: string[];
  avatarUrl: string;
  avatarDisplay: AvatarDisplay | null;
  updatedAt: string;
}> {
  const updatedAt = new Date().toISOString();
  const serializedDisplay = serializeAvatarDisplay(avatarDisplay);
  await db
    .prepare(
      `UPDATE users SET avatar_url = ?, avatar_display = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(avatarUrl, serializedDisplay, updatedAt, userId)
    .run();

  const { results: memberships } = await db
    .prepare(`SELECT server_id FROM server_members WHERE user_id = ?`)
    .bind(userId)
    .all();

  const userRow = (await db
    .prepare(`SELECT username, avatar_display FROM users WHERE id = ?`)
    .bind(userId)
    .first()) as { username: string; avatar_display: string | null } | null;

  return {
    username: userRow?.username ?? null,
    serverIds: (memberships ?? []).map(
      (m: Record<string, unknown>) => m.server_id as string,
    ),
    avatarUrl,
    avatarDisplay: normalizeAvatarDisplay(userRow?.avatar_display),
    updatedAt,
  };
}

export async function updateProfileAsset(
  db: D1Database,
  userId: string,
  kind: ProfileAssetKind,
  asset: { url: string; contentType: string },
): Promise<{
  username: string | null;
  serverIds: string[];
  updatedAt: string;
  user: Pick<
    UserProfile,
    | "banner_url"
    | "banner_content_type"
    | "nameplate_url"
    | "nameplate_content_type"
  >;
}> {
  const updatedAt = new Date().toISOString();
  const versionedUrl = withVersionedAssetUrl(asset.url, updatedAt);
  const urlColumn = `${kind}_url`;
  const contentTypeColumn = `${kind}_content_type`;

  await db
    .prepare(
      `UPDATE users SET ${urlColumn} = ?, ${contentTypeColumn} = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(versionedUrl, asset.contentType, updatedAt, userId)
    .run();

  const { results: memberships } = await db
    .prepare(`SELECT server_id FROM server_members WHERE user_id = ?`)
    .bind(userId)
    .all();

  const userRow = (await db
    .prepare(
      `SELECT username, banner_url, banner_content_type, nameplate_url, nameplate_content_type FROM users WHERE id = ?`,
    )
    .bind(userId)
    .first()) as Pick<
    UserProfile,
    | "username"
    | "banner_url"
    | "banner_content_type"
    | "nameplate_url"
    | "nameplate_content_type"
  > | null;

  return {
    username: userRow?.username ?? null,
    serverIds: (memberships ?? []).map(
      (m: Record<string, unknown>) => m.server_id as string,
    ),
    updatedAt,
    user: {
      banner_url: userRow?.banner_url ?? null,
      banner_content_type: userRow?.banner_content_type ?? null,
      nameplate_url: userRow?.nameplate_url ?? null,
      nameplate_content_type: userRow?.nameplate_content_type ?? null,
    },
  };
}

export async function clearProfileAsset(
  db: D1Database,
  userId: string,
  kind: ProfileAssetKind,
): Promise<{
  username: string | null;
  serverIds: string[];
  updatedAt: string;
  user: Pick<
    UserProfile,
    | "banner_url"
    | "banner_content_type"
    | "nameplate_url"
    | "nameplate_content_type"
  >;
}> {
  const updatedAt = new Date().toISOString();
  const urlColumn = `${kind}_url`;
  const contentTypeColumn = `${kind}_content_type`;

  await db
    .prepare(
      `UPDATE users SET ${urlColumn} = NULL, ${contentTypeColumn} = NULL, updated_at = ? WHERE id = ?`,
    )
    .bind(updatedAt, userId)
    .run();

  const { results: memberships } = await db
    .prepare(`SELECT server_id FROM server_members WHERE user_id = ?`)
    .bind(userId)
    .all();

  const userRow = (await db
    .prepare(
      `SELECT username, banner_url, banner_content_type, nameplate_url, nameplate_content_type FROM users WHERE id = ?`,
    )
    .bind(userId)
    .first()) as Pick<
    UserProfile,
    | "username"
    | "banner_url"
    | "banner_content_type"
    | "nameplate_url"
    | "nameplate_content_type"
  > | null;

  return {
    username: userRow?.username ?? null,
    serverIds: (memberships ?? []).map(
      (m: Record<string, unknown>) => m.server_id as string,
    ),
    updatedAt,
    user: {
      banner_url: userRow?.banner_url ?? null,
      banner_content_type: userRow?.banner_content_type ?? null,
      nameplate_url: userRow?.nameplate_url ?? null,
      nameplate_content_type: userRow?.nameplate_content_type ?? null,
    },
  };
}

// ─── fetchReadStates ─────────────────────────────────────────────────────────

/**
 * The two statements `fetchReadStates` runs, for a caller that adds them to a
 * batch of its own; `parseReadStates` reads their results.
 *
 * The channels the user reads are those of the servers they are in and their
 * DMs. The newest message of each comes from the channel's own index entry
 * (one seek per channel), not from a pass over every message there is.
 */
export function readStateStatements(
  db: D1Database,
  userId: string,
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `SELECT rs.channel_id, rs.last_read_at
       FROM read_states rs
       WHERE rs.user_id = ?
         AND (rs.channel_id IN (
                SELECT c.id FROM server_members sm
                JOIN channels c ON c.server_id = sm.server_id
                WHERE sm.user_id = ?)
              OR rs.channel_id IN (
                SELECT dm.channel_id FROM dm_recipients dm WHERE dm.user_id = ?))`,
      )
      .bind(userId, userId, userId),
    db
      .prepare(
        `SELECT ch.channel_id AS channel_id,
                (SELECT MAX(m.created_at) FROM messages m WHERE m.channel_id = ch.channel_id) AS last_message_at
           FROM (
             SELECT c.id AS channel_id FROM server_members sm
             JOIN channels c ON c.server_id = sm.server_id
             WHERE sm.user_id = ?
             UNION
             SELECT dm.channel_id AS channel_id FROM dm_recipients dm WHERE dm.user_id = ?
           ) ch`,
      )
      .bind(userId, userId),
  ];
}

export interface ReadStates {
  read_states: Record<string, unknown>[];
  last_messages: Record<string, unknown>[];
}

/**
 * What `readStateStatements` found, from their batch results, for the
 * channels in `readable` only: a channel the user's roles or overrides hide
 * has neither a read state nor a newest message time here.
 */
export function parseReadStates(
  results: ReadonlyArray<D1Result<unknown>>,
  readable: ReadonlySet<string>,
): ReadStates {
  const [readResult, latestResult] = results;
  const readableRow = (row: Record<string, unknown>) =>
    typeof row.channel_id === "string" && readable.has(row.channel_id);
  return {
    read_states: (
      (readResult?.results ?? []) as Record<string, unknown>[]
    ).filter(readableRow),
    // Channels with no message come back with a null time; filtering them
    // here keeps the query from computing the latest time twice.
    last_messages: (
      (latestResult?.results ?? []) as Record<string, unknown>[]
    ).filter((row) => row.last_message_at != null && readableRow(row)),
  };
}

/**
 * The read states and newest message times of the channels the user can
 * read, in one batch: the statements of `readStateStatements` and those that
 * say which channels the user can read.
 */
export async function fetchReadStates(
  db: D1Database,
  userId: string,
): Promise<ReadStates> {
  const results = await db.batch([
    ...readStateStatements(db, userId),
    ...readableChannelsStatements(db, userId),
  ]);
  return parseReadStates(
    results.slice(0, 2),
    await parseReadableChannels(db, userId, results.slice(2)),
  );
}

// ─── fetchAuditLogs ──────────────────────────────────────────────────────────

export interface FormattedAuditLog {
  id: string;
  server_id: string;
  actor_id: string;
  action_type: string;
  target_id: string | null;
  changes: unknown;
  reason: string | null;
  created_at: string;
  actor: {
    id: string;
    username: string;
    display_name: string | null;
    avatar_url: string | null;
  };
}

export async function fetchAuditLogs(
  db: D1Database,
  serverId: string,
  opts: { limit?: number; page?: number } = {},
): Promise<FormattedAuditLog[]> {
  const limit = Math.min(opts.limit ?? 50, 100);
  const page = Math.max(opts.page ?? 1, 1);
  const offset = (page - 1) * limit;

  const { results } = await db
    .prepare(
      `SELECT
         a.id, a.server_id, a.actor_id, a.action_type,
         a.target_id, a.changes, a.reason, a.created_at,
         u.id as user_id, u.username as user_username,
         u.display_name as user_display_name, u.avatar_url as user_avatar_url
       FROM server_audit_logs a
       JOIN users u ON a.actor_id = u.id
       WHERE a.server_id = ?
       ORDER BY a.created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(serverId, limit, offset)
    .all();

  return (results ?? []).map((row: any) => {
    let parsedChanges = null;
    if (row.changes) {
      try {
        parsedChanges = JSON.parse(row.changes as string);
      } catch {}
    }

    return {
      id: row.id,
      server_id: row.server_id,
      actor_id: row.actor_id,
      action_type: row.action_type,
      target_id: row.target_id,
      changes: parsedChanges,
      reason: row.reason,
      created_at: row.created_at,
      actor: {
        id: row.user_id,
        username: row.user_username,
        display_name: row.user_display_name,
        avatar_url: row.user_avatar_url,
      },
    };
  });
}
