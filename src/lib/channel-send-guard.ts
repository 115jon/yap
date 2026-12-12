// ── "May this user send here?" as SQL ───────────────────────────────────────
// The send path puts this in front of its INSERT, so the permission check and
// the write are ONE statement (one D1 round trip): the row is stored only when
// the guard holds, and an INSERT that stores nothing is the refusal.
//
// It decides what the JS side decides, from the same rows:
//  - a server channel: the member's roles (no membership, no roles, nothing),
//    then the channel overrides in order (@everyone, the member's other roles
//    together, the member's own), as resolveVisibleChannelPermissions does;
//    ADMINISTRATOR in the roles alone allows everything; otherwise
//    VIEW_CHANNELS and SEND_MESSAGES must both survive;
//  - a DM: the user is a recipient, no block either way, and the other
//    recipient's "who can DM you" setting does not refuse them
//    (block.service dmBlockState and dm-permission.service
//    dmPermissionRefusedBy);
//  - either: the account is not suspended and not waiting for deletion.
// services/__tests__/message.send-guard.test.ts runs this against those
// functions.
//
// The bits are tracked per permission (SQLite has no bitwise-OR aggregate):
// `MAX(col & bit)` is that bit across rows, and OR-ing the three gives the
// bits this check needs.

import { PERMISSIONS } from "@/lib/permissions";

const ADMIN = PERMISSIONS.ADMINISTRATOR;
const VIEW = PERMISSIONS.VIEW_CHANNELS;
const SEND = PERMISSIONS.SEND_MESSAGES;
const BITS = ADMIN | VIEW | SEND;

/** The bits of `column` that any row has, for the three permissions used. */
function orBits(column: string): string {
  return `(COALESCE(MAX(${column} & ${ADMIN}), 0) | COALESCE(MAX(${column} & ${VIEW}), 0) | COALESCE(MAX(${column} & ${SEND}), 0))`;
}

/**
 * The `WITH` clause that defines `guard`: one row (`ok = 1`) when the user
 * may send in the channel, none otherwise. It reads `?1` (channel id) and
 * `?2` (user id); a statement that uses it numbers all its parameters.
 */
export const SEND_GUARD_WITH = `WITH
ch AS (
  SELECT id, server_id, channel_type FROM channels WHERE id = ?1
),
my_roles AS (
  SELECT r.id AS id, r.permissions AS permissions, r.is_default AS is_default
    FROM ch
    JOIN server_members sm ON sm.server_id = ch.server_id AND sm.user_id = ?2
    JOIN member_roles mr ON mr.server_id = sm.server_id AND mr.user_id = sm.user_id
    JOIN roles r ON r.id = mr.role_id
),
base AS (
  SELECT COUNT(*) AS n,
         ${orBits("permissions")} AS bits,
         MAX(CASE WHEN is_default = 1 THEN id END) AS everyone
    FROM my_roles
),
everyone_override AS (
  SELECT COALESCE(MAX(co.allow & ${BITS}), 0) AS allow,
         COALESCE(MAX(co.deny & ${BITS}), 0) AS deny
    FROM channel_permission_overrides co
    JOIN base ON co.target_id = base.everyone
   WHERE co.channel_id = ?1 AND co.target_type = 'role'
),
role_overrides AS (
  SELECT ${orBits("co.allow")} AS allow, ${orBits("co.deny")} AS deny
    FROM channel_permission_overrides co, base
   WHERE co.channel_id = ?1 AND co.target_type = 'role'
     AND co.target_id IN (SELECT id FROM my_roles)
     AND co.target_id IS NOT base.everyone
),
user_override AS (
  SELECT COALESCE(MAX(co.allow & ${BITS}), 0) AS allow,
         COALESCE(MAX(co.deny & ${BITS}), 0) AS deny
    FROM channel_permission_overrides co
   WHERE co.channel_id = ?1 AND co.target_type = 'user' AND co.target_id = ?2
),
calc AS (
  SELECT base.n AS n,
         base.bits AS base_bits,
         (((((base.bits & ~everyone_override.deny) | everyone_override.allow)
             & ~role_overrides.deny) | role_overrides.allow)
             & ~user_override.deny) | user_override.allow AS bits
    FROM base, everyone_override, role_overrides, user_override
),
guard AS (
  SELECT 1 AS ok
    FROM ch
   WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = ?2 AND suspended_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = ?2)
     AND CASE
       WHEN ch.channel_type = 'dm' OR ch.server_id IS NULL THEN
         EXISTS (SELECT 1 FROM dm_recipients WHERE channel_id = ?1 AND user_id = ?2)
         AND NOT EXISTS (
           SELECT 1
             FROM dm_recipients other
             JOIN channels c ON c.id = other.channel_id AND c.channel_type = 'dm'
             JOIN relationships r
               ON r.type = 1
              AND ((r.user_id = ?2 AND r.target_user_id = other.user_id)
                OR (r.user_id = other.user_id AND r.target_user_id = ?2))
            WHERE other.channel_id = ?1 AND other.user_id != ?2
         )
         AND NOT EXISTS (
           SELECT 1
             FROM dm_recipients other
             JOIN channels c ON c.id = other.channel_id AND c.channel_type = 'dm'
             JOIN users u ON u.id = other.user_id
            WHERE other.channel_id = ?1 AND other.user_id != ?2
              AND COALESCE(u.dm_permission, 'everyone') <> 'everyone'
              AND NOT EXISTS (
                SELECT 1 FROM messages m
                 WHERE m.channel_id = other.channel_id AND m.author_id = other.user_id
              )
              AND (
                u.dm_permission = 'nobody'
                OR NOT (
                  EXISTS (
                    SELECT 1 FROM relationships
                     WHERE type = 0
                       AND ((user_id = ?2 AND target_user_id = other.user_id)
                         OR (user_id = other.user_id AND target_user_id = ?2))
                  )
                  OR EXISTS (
                    SELECT 1 FROM server_members mine
                      JOIN server_members theirs ON theirs.server_id = mine.server_id
                     WHERE mine.user_id = ?2 AND theirs.user_id = other.user_id
                  )
                )
              )
         )
       ELSE
         (SELECT n > 0
             AND ((base_bits & ${ADMIN}) <> 0
               OR ((bits & ${ADMIN | VIEW}) <> 0 AND (bits & ${ADMIN | SEND}) <> 0))
            FROM calc)
     END
)`;
