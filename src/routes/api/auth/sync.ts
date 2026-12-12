import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";

import {
  apiError,
  apiSuccess,
  broadcastToUserServers,
  getDB,
} from "@/lib/api-helpers";
import { logger } from "@/lib/logger";
import { liveSessionCache } from "@/server/kova-session-cache";
import { applyProfileThemeDefaults } from "@/lib/profile-customization";
import { normalizeUsernameForStorage } from "@/lib/validations";
import { checkRateLimitDO, RATE_LIMITS } from "@/lib/rate-limit";
import { isFeatureEnabled } from "@/services/site-flags.service";
import type { D1Database } from "@cloudflare/workers-types";

type RalphAuthWebhook = {
  id?: string;
  event?: string;
  type?: string;
  timestamp?: string | number;
  data?: {
    id?: string;
    userId?: string;
    /** `session.revoked` / `session.deleted`: the session that ended. */
    sessionId?: string;
    /** `session.revoked`: why, and every session it ended (sid = session id). */
    reason?: string;
    sessions?: Array<{ sid?: string; appId?: string }>;
    username?: string | null;
    name?: string | null;
    displayName?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    email?: string | null;
    image?: string | null;
    imageUrl?: string | null;
    avatarUrl?: string | null;
    bio?: string | null;
    actorName?: string | null;
    actorEmail?: string | null;
  };
};

async function syncAndBroadcast(
  db: D1Database,
  userId: string,
  username: string,
  event: string,
): Promise<void> {
  const userRow = (await db
    .prepare(
      `SELECT avatar_url, avatar_display, theme_preference, theme_sync_enabled, updated_at FROM users WHERE id = ?`,
    )
    .bind(userId)
    .first()) as {
    avatar_url: string | null;
    avatar_display: string | null;
    theme_preference: string | null;
    theme_sync_enabled: number;
    updated_at: string | null;
  } | null;

  logger.info("User synced from Ralph Auth webhook", { userId, event });

  await broadcastToUserServers(userId, "USER_PROFILE_UPDATE", {
    user_id: userId,
    username,
    avatar_url: userRow?.avatar_url ?? null,
    avatar_display: userRow?.avatar_display ?? null,
    theme_preference: userRow?.theme_preference ?? null,
    theme_sync_enabled: userRow?.theme_sync_enabled === 1,
    updated_at: userRow?.updated_at ?? null,
  });
}

export const POST = async ({ request }: any) => {
  const rawBody = await request.text();
  const signature =
    request.headers.get("x-ralph-auth-signature") ??
    request.headers.get("x-webhook-signature");

  const webhookSecret =
    (
      env as unknown as CloudflareEnv & {
        KOVA_AUTH_WEBHOOK_SECRET?: string;
        RALPH_AUTH_WEBHOOK_SECRET?: string;
      }
    ).KOVA_AUTH_WEBHOOK_SECRET ??
    (
      env as unknown as CloudflareEnv & {
        KOVA_AUTH_WEBHOOK_SECRET?: string;
        RALPH_AUTH_WEBHOOK_SECRET?: string;
      }
    ).RALPH_AUTH_WEBHOOK_SECRET;

  if (!webhookSecret) {
    logger.error(
      "KOVA_AUTH_WEBHOOK_SECRET / RALPH_AUTH_WEBHOOK_SECRET not configured",
    );
    return apiError("Server misconfigured", 500);
  }

  if (
    !signature ||
    !(await verifyWebhookSignature(
      signedMessage(request, rawBody),
      signature,
      webhookSecret,
    ))
  ) {
    logger.security("webhook_signature_invalid", {
      path: "/api/auth/sync",
      has_signature: !!signature,
    });
    return apiError("Invalid webhook signature", 400);
  }

  // Replay protection (a timestamp window and a delivery-id check) belongs
  // here, between the signature and the handling below, once Kova sends the
  // headers for it: see `signedMessage`.
  let body: RalphAuthWebhook;
  try {
    body = JSON.parse(rawBody) as RalphAuthWebhook;
  } catch {
    return apiError("Invalid JSON", 400);
  }

  const event = body.event ?? body.type;
  const user = body.data;
  const userId = user?.userId ?? user?.id;
  if (!event || !userId || !user) {
    return apiError("Invalid webhook payload", 400);
  }

  const rl = await checkRateLimitDO(userId, "auth-sync", RATE_LIMITS.AUTH_SYNC);
  if (rl) return rl;

  const db = getDB();
  const username = normalizeUsernameForStorage(
    user.username ??
      usernameFromEmail(user.email ?? user.actorEmail) ??
      `user_${userId.slice(-6)}`,
    `user_${userId.slice(-6)}`,
  );
  const fullName = [user.firstName, user.lastName].filter(Boolean).join(" ");
  const displayName =
    user.displayName ?? user.name ?? user.actorName ?? (fullName || username);
  const avatarUrl = user.avatarUrl ?? user.imageUrl ?? user.image ?? null;
  const bio = user.bio ?? null;
  const defaultProfileTheme = applyProfileThemeDefaults({});

  switch (event) {
    case "user.created":
    case "user.signUp":
    case "user.signed_up": {
      // New sign-ups switched off (site flags): no profile for an id Yap
      // has not seen. A 200, so Kova does not retry the delivery.
      if (
        !(await isFeatureEnabled("signups", db)) &&
        !(await db
          .prepare(`SELECT 1 FROM users WHERE id = ?`)
          .bind(userId)
          .first())
      ) {
        logger.info("Sign-up refused while sign-ups are paused", { userId });
        return apiSuccess({ received: true, skipped: "signups_paused" });
      }
      await db
        .prepare(
          `INSERT INTO users (id, username, display_name, avatar_url, bio, status, profile_accent_color, profile_background_color, created_at)
         VALUES (?, ?, ?, ?, ?, 'online', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           username = excluded.username,
           display_name = COALESCE(users.display_name, excluded.display_name),
           avatar_url = CASE
             WHEN users.avatar_url LIKE '/api/avatars/%' THEN users.avatar_url
             ELSE excluded.avatar_url
           END,
           bio = COALESCE(users.bio, excluded.bio),
           profile_accent_color = COALESCE(users.profile_accent_color, excluded.profile_accent_color),
           profile_background_color = COALESCE(users.profile_background_color, excluded.profile_background_color)
         -- An account waiting for deletion stays hidden until restored.
         WHERE users.id NOT IN (SELECT user_id FROM account_deletions)`,
        )
        .bind(
          userId,
          username,
          displayName,
          avatarUrl,
          bio,
          defaultProfileTheme.profile_accent_color,
          defaultProfileTheme.profile_background_color,
          new Date().toISOString(),
        )
        .run();

      await syncAndBroadcast(db, userId, username, event);
      break;
    }
    case "user.updated":
    case "user.update": {
      await db
        .prepare(
          `UPDATE users SET
           username = ?,
           display_name = CASE
             WHEN display_name IS NOT NULL AND display_name != '' THEN display_name
             ELSE ?
           END,
           avatar_url = CASE
             WHEN avatar_url LIKE '/api/avatars/%' THEN avatar_url
             ELSE ?
           END,
           bio = COALESCE(bio, ?)
         WHERE id = ?
           -- An account waiting for deletion stays hidden until restored.
           AND id NOT IN (SELECT user_id FROM account_deletions)`,
        )
        .bind(username, displayName, avatarUrl, bio, userId)
        .run();

      await syncAndBroadcast(db, userId, username, event);
      break;
    }
    case "user.deleted":
    case "user.delete": {
      await db
        .prepare(`UPDATE users SET status = 'offline' WHERE id = ?`)
        .bind(userId)
        .run();
      // Their cached sessions and app JWTs (server/kova-session-cache) must
      // not outlive the account. A marker that was not written fails the
      // delivery, so Kova sends it again.
      try {
        await liveSessionCache().revokeUser(userId);
      } catch (error) {
        logger.error("Revocation marker not written", { userId, error });
        return apiError("Could not record the revocation", 503);
      }
      logger.info("User deleted from Ralph Auth webhook", { userId });
      break;
    }
    // A session ended on Kova's side stops being served from the session
    // cache, and its app JWTs (at most 300 s old) stop passing. A marker that
    // was not written fails the delivery, so Kova sends it again.
    case "session.revoked":
    case "session.deleted": {
      const sessionIds = new Set<string>();
      if (user.sessionId) sessionIds.add(user.sessionId);
      for (const entry of user.sessions ?? []) {
        if (typeof entry?.sid === "string" && entry.sid) {
          sessionIds.add(entry.sid);
        }
      }
      try {
        const cache = liveSessionCache();
        for (const sid of sessionIds) await cache.revokeSession(sid);
      } catch (error) {
        logger.error("Revocation marker not written", { userId, error });
        return apiError("Could not record the revocation", 503);
      }
      logger.info("Session revoked from Ralph Auth webhook", {
        userId,
        sessions: sessionIds.size,
        reason: user.reason,
      });
      break;
    }
  }

  return apiSuccess({ success: true });
};

/**
 * What the signature covers. Today the raw body. A signature over
 * `<timestamp>.<body>`, with the timestamp held to a window of 5 minutes and
 * the delivery id remembered, would change this one function (and add the
 * checks at the marked place in `POST`), not the handlers.
 */
function signedMessage(_request: Request, rawBody: string): string {
  return rawBody;
}

async function verifyWebhookSignature(
  message: string,
  signature: string,
  secret: string,
): Promise<boolean> {
  const expected = await hmacSha256(message, secret);
  const cleaned = signature.replace(/^sha256=/, "");
  return (
    timingSafeEqual(cleaned, expected.hex) ||
    timingSafeEqual(cleaned, expected.base64)
  );
}

async function hmacSha256(rawBody: string, secret: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
  const bytes = new Uint8Array(digest);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const base64 = btoa(String.fromCharCode(...bytes));
  return { hex, base64 };
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i += 1) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

function usernameFromEmail(email?: string | null) {
  return email?.split("@")[0] || null;
}

export const Route = createFileRoute("/api/auth/sync")({
  server: {
    handlers: {
      POST,
    },
  },
});
