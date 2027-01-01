import { createFileRoute } from "@tanstack/react-router";
import { waitUntil } from "cloudflare:workers";

import {
  accountGateRefusal,
  apiError,
  apiSuccess,
  broadcastToChannel,
  broadcastToServerMembers,
  broadcastToUser,
  genId,
  getBucket,
  getDB,
  getEnv,
  requireAuth,
} from "@/lib/api-helpers";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import { requireChannelAccess } from "@/lib/require-channel-access";
import { getUserChannelPermissions } from "@/lib/require-permission";
import { ServiceError } from "@/lib/service-error";
import { logger } from "@/lib/logger";
import { validateBody } from "@/lib/validate-body";
import { Schema } from "effect";
import { withDefault } from "@/lib/schema";
import { keptStoredEmbeds } from "@/lib/embed-removal";
import type { EmbedInfo } from "@/lib/types";
import { proxyEmbedsForDelivery } from "@/server/media-proxy/rewrite";
import {
  createMessage,
  deleteMessage,
  editMessage,
  getDMRecipients,
  isFreshSend,
  listMessages,
  normalizeMessageLimit,
  readHistoryPage,
  refreshMessageEmbeds,
  unusableAttachments,
} from "@/services/message.service";
import {
  scheduleMessagePostprocessing,
  scheduleR2Cleanup,
  scheduleSearchIndex,
} from "@/lib/background-tasks";
import { recordR2CleanupFailure } from "@/services/r2-cleanup.service";
import { scheduleMessageSent } from "@/services/stats.service";
import { blockRefusal, dmBlockState } from "@/services/block.service";
import {
  contactRefusalError,
  dmContactRefusal,
} from "@/services/dm-permission.service";
import { cfTimeZone } from "@/lib/request-time-zone";
import {
  currentTiming,
  measureCurrent,
  TIMING_LOG_SAMPLE_RATE,
} from "@/server/timing";

// GET /api/channels/:id/messages — get message history (paginated)
export const GET = async ({ request, params }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;

  const { id: channelId } = params;

  const url = new URL(request.url);
  const limit = normalizeMessageLimit(url.searchParams.get("limit"));
  const pageOptions = {
    limit,
    before: url.searchParams.get("before"),
    after: url.searchParams.get("after"),
    around: url.searchParams.get("around"),
  };

  const db = getDB();

  try {
    // The access check and the page in one round trip; nothing of the page
    // goes out unless the check allows it. An "around" page, or a batch that
    // failed, checks access first and reads the page after.
    const together = await readHistoryPage(db, userId, channelId, pageOptions);
    if (together !== null && together.access === null) {
      return Response.json(
        { error: "Channel not found or access denied" },
        { status: 403 },
      );
    }
    if (together?.page == null) {
      const accessResult = await requireChannelAccess(userId, channelId);
      if (accessResult instanceof Response) return accessResult;
    }
    const result =
      together?.page ??
      (await listMessages(db, channelId, userId, pageOptions));

    if (result.mode === "around") {
      return apiSuccess({
        messages: result.messages,
        hasMoreBefore: result.hasMoreBefore,
        hasMoreAfter: result.hasMoreAfter,
      });
    }
    if (result.mode === "after") {
      return apiSuccess({
        messages: result.messages,
        hasMoreAfter: result.hasMoreAfter,
      });
    }
    return apiSuccess({
      messages: result.messages,
      hasMoreBefore: result.hasMoreBefore,
      hasMoreAfter: result.hasMoreAfter,
    });
  } catch (e) {
    if (e instanceof ServiceError) {
      return apiError(e.message, e.status, e.code);
    }
    throw e;
  }
};

// Permissive schema: validates structure only (types + shape), not business
// rules. The content-or-attachments requirement is enforced separately below,
// exactly as before, so existing clients are unaffected.
const messageCreateSchema = Schema.Struct({
  content: withDefault(Schema.String.check(Schema.isMaxLength(4000)), ""),
  reply_to_id: Schema.optional(Schema.String),
  // A retried send with the same nonce gets its first message back.
  nonce: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  attachment_ids: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  nsfw_attachment_ids: Schema.optional(
    Schema.mutable(Schema.Array(Schema.String)),
  ),
});

/**
 * Why this user may not send in the channel: the 403 for it, or null when the
 * account, channel access, SEND_MESSAGES and (in a 1:1 DM) block and contact
 * checks all pass. The send itself does not run these: its INSERT carries the same
 * rules as SQL (lib/channel-send-guard), so this runs only to name the
 * refusal after a send stored nothing, or to put a 403 ahead of a 400/429.
 */
async function sendRefusal(
  userId: string,
  channelId: string,
): Promise<Response | null> {
  return measureCurrent("perm", async () => {
    const gate = await accountGateRefusal(userId);
    if (gate) return gate;
    const accessResult = await requireChannelAccess(userId, channelId);
    if (accessResult instanceof Response) return accessResult;

    // SEND_MESSAGES for server channels. The access check already computed
    // the final bitfield (roles + overrides): no second query.
    const { serverId, permissions: perms } = accessResult;
    if (serverId) {
      if (perms === null || !hasPermission(perms, PERMISSIONS.SEND_MESSAGES)) {
        return apiError(
          "You do not have permission to send messages in this channel",
          403,
        );
      }
    } else {
      // A block either way closes a 1:1 DM to new messages (Discord-style),
      // and so does the recipient's "who can DM you" setting until they have
      // written there themselves (dm-permission.service.ts).
      const contact = await dmContactRefusal(getDB(), userId, channelId);
      if (contact) {
        const refusal = contactRefusalError(contact);
        return apiError(refusal.message, refusal.status, refusal.code);
      }
    }
    return null;
  });
}

/**
 * The 400 for a send that stored nothing because of a file, naming the files
 * among those the sender sent; null when the files are not the reason.
 */
async function attachmentRefusal(
  userId: string,
  channelId: string,
  attachmentIds: string[] = [],
): Promise<Response | null> {
  if (attachmentIds.length === 0) return null;
  const unusable = await unusableAttachments(
    getDB(),
    channelId,
    userId,
    attachmentIds,
  );
  if (unusable.length === 0) return null;
  logger.warn("message.attachment_unavailable", {
    channelId,
    sent: attachmentIds.length,
    unusable: unusable.length,
  });
  return Response.json(
    {
      error: "A file could not be attached. Add it again and resend.",
      code: "ATTACHMENT_UNAVAILABLE",
      attachment_ids: unusable,
    },
    { status: 400 },
  );
}

// POST /api/channels/:id/messages — send a message
//
// One D1 round trip on the way in: the permission check and the INSERT are
// one batch (createMessage with `guarded`), and the 201 is built from what
// the batch returns. Only a refusal pays for more queries, to say which one.
export const POST = async ({ request, params }: any) => {
  // The suspension and pending-deletion checks are in the INSERT's guard.
  const authResult = await requireAuth(undefined, { deferAccountGate: true });
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;

  const { id: channelId } = params;

  // What is wrong with the request itself comes second to who may send: a
  // caller who may not send here gets the 403, not a 429 or a 400.
  let early = checkRateLimit(userId, "message-send", RATE_LIMITS.MESSAGE_SEND);
  let body: typeof messageCreateSchema.Type | undefined;
  if (!early) {
    const bodyResult = await validateBody(
      request,
      messageCreateSchema,
      request,
    );
    if (bodyResult instanceof Response) {
      early = bodyResult;
    } else if (
      !bodyResult.content?.trim() &&
      !(bodyResult.attachment_ids && bodyResult.attachment_ids.length > 0)
    ) {
      early = apiError("Content or attachments required", 400);
    } else {
      body = bodyResult;
    }
  }
  if (early || !body) {
    return (await sendRefusal(userId, channelId)) ?? early!;
  }

  const db = getDB();
  const messageId = genId();

  let created = await createMessage(db, channelId, userId, messageId, body, {
    guarded: true,
  });
  if (!created) {
    const refusal = await sendRefusal(userId, channelId);
    if (refusal) return refusal;
    // The checks above allow it, so what stopped it is a file, or the guard (a
    // role or override changed in between). The checks are the rules: send on
    // their word. A repeat must be tried before its files are asked about, which
    // are on the message it stored the first time.
    created = await createMessage(db, channelId, userId, messageId, body);
    if (!created) {
      return (
        (await attachmentRefusal(userId, channelId, body.attachment_ids)) ??
        apiError("Message could not be sent", 409)
      );
    }
    logger.warn("message.send_guard_disagreed", { channelId });
  }
  const { message, serverId } = created;
  // The same nonce already stored this message: answer as the first send did,
  // and do not notify or count it a second time. While it is fresh it is fanned
  // out again (the first request may have died before its fan-out; clients
  // dedupe by id), and an older one is not.
  if (created.duplicate && !isFreshSend(String(message.created_at))) {
    return apiSuccess(message, 201);
  }
  const repeated = created.duplicate === true;
  if (!repeated) {
    scheduleSearchIndex(getEnv(), messageId, waitUntil);
    const sentAt = new Date(String(message.created_at));
    scheduleMessageSent(
      waitUntil,
      db,
      userId,
      Number.isNaN(sentAt.getTime()) ? new Date() : sentAt,
      // Night owl reads Cloudflare's time zone for the request, not the client.
      cfTimeZone(request),
    );
  }
  const revision = Number(message.content_revision ?? 1);
  const postprocessingTask = {
    messageId,
    channelId,
    revision,
    notify: true,
  } as const;
  // Broadcast MESSAGE_CREATE (without embeds) — Discord-style. The response
  // does not wait on the gateway DO: the client already has the message in
  // it. Postprocessing is chained after the fan-out so embed and notification
  // events still follow MESSAGE_CREATE, as when this was awaited inline.
  //
  // Order: the message is stored (and its postprocessing job recorded) before
  // the 201; the fan-out runs after it; postprocessing is scheduled once the
  // fan-out has settled. A fan-out failure is logged, not rethrown, so it
  // never skips postprocessing. If the isolate is cut after the 201, the
  // recorded job is what retries it. The sender learns of the message from
  // the 201 body, so a failed fan-out costs the other members a live event,
  // not the message.
  const timing = currentTiming();
  const endFanout = timing?.begin("fanout");
  const fanOut = (async () => {
    if (serverId) {
      await broadcastToServerMembers(serverId, "MESSAGE_CREATE", message);
    } else {
      // DM: broadcast to channel subscribers (sender) + each recipient
      const [recipients] = await Promise.all([
        getDMRecipients(db, channelId, userId),
        broadcastToChannel(channelId, "MESSAGE_CREATE", message),
      ]);
      await Promise.all(
        recipients.map((recipientId) =>
          broadcastToUser(recipientId, "MESSAGE_CREATE", message),
        ),
      );
    }
  })()
    .catch((error: unknown) => {
      console.error({
        level: "ERROR",
        message: "message.broadcast_failed",
        timestamp: new Date().toISOString(),
        channelId,
        messageId,
        error: error instanceof Error ? error.name : "unknown",
      });
    })
    .finally(() => {
      endFanout?.();
      // The fan-out ends after the response is out, so its time is not in
      // the header; a sampled line carries the whole request's numbers.
      if (timing && Math.random() < TIMING_LOG_SAMPLE_RATE) {
        logger.info("message.send.timing", timing.fields());
      }
    });
  waitUntil(
    fanOut.then(() => {
      // A repeat has its job already.
      if (repeated) return;
      return scheduleMessagePostprocessing(
        getEnv(),
        postprocessingTask,
        waitUntil,
        { outboxRecorded: true },
      );
    }),
  );

  return apiSuccess(message, 201);
};

// Permissive: structure only. A non-array `message_ids` used to reach
// `.length` unchecked; it is now a 400 INVALID_BODY like any other bad shape.
const messageEditSchema = Schema.Struct({
  message_id: Schema.optional(Schema.String),
  message_ids: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
  refresh_embeds: Schema.optional(Schema.Boolean),
  content: Schema.optional(Schema.String),
  embeds: Schema.optional(Schema.mutable(Schema.Array(Schema.Unknown))),
});

const messageDeleteSchema = Schema.Struct({
  message_id: Schema.optional(Schema.String),
});

// PATCH /api/channels/:id/messages — edit a message
export const PATCH = async ({ request, params }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;

  const { id: channelId } = params;

  const accessResult = await requireChannelAccess(userId, channelId);
  if (accessResult instanceof Response) return accessResult;

  const body = await validateBody(request, messageEditSchema);
  if (body instanceof Response) return body;
  const db = getDB();

  if (body.refresh_embeds) {
    const messageIds =
      body.message_ids ?? (body.message_id ? [body.message_id] : []);
    if (messageIds.length === 0 || messageIds.length > 50) {
      return apiError("message_ids required", 400);
    }

    const updates = await refreshMessageEmbeds(db, channelId, messageIds);
    const { serverId: refreshServerId } = accessResult as {
      serverId: string | null;
    };
    for (const update of updates) {
      if (refreshServerId) {
        await broadcastToServerMembers(
          refreshServerId,
          "MESSAGE_UPDATE",
          update,
        );
      } else {
        await broadcastToChannel(channelId, "MESSAGE_UPDATE", update);
      }
    }
    return apiSuccess({ updated: updates.length });
  }

  if (!body.message_id) {
    return apiError("message_id required", 400);
  }

  if (body.content !== undefined && body.content.length > 4000) {
    return apiError("Message content is too long", 400);
  }

  // Must provide either content or embeds update
  if (!body.content?.trim() && !Array.isArray(body.embeds)) {
    return apiError("content or embeds required", 400);
  }

  // No edits (content or embed removal) in a 1:1 DM closed by a block.
  if ((accessResult as { serverId: string | null }).serverId === null) {
    const block = await dmBlockState(db, userId, channelId);
    if (block) {
      const refusal = blockRefusal(block);
      return apiError(refusal.message, refusal.status, refusal.code);
    }
  }

  try {
    // Removing embeds (no content change)
    if (Array.isArray(body.embeds) && !body.content?.trim()) {
      // Verify ownership
      const msg = (await db
        .prepare(
          `SELECT author_id, content_revision, embeds
           FROM messages WHERE id = ? AND channel_id = ?`,
        )
        .bind(body.message_id, channelId)
        .first()) as {
        author_id: string;
        content_revision: number;
        embeds: string | null;
      } | null;
      if (!msg) return apiError("Message not found", 404);
      if (msg.author_id !== userId) return apiError("Not your message", 403);
      // Only stored previews can stay: an author never writes embeds.
      const kept = keptStoredEmbeds(body.embeds, parseEmbeds(msg.embeds));
      if (!kept) return apiError("Embeds can only be removed", 400);

      const cleared = await db
        .prepare(
          `UPDATE messages
           SET embeds = ?, content_revision = content_revision + 1
           WHERE id = ? AND channel_id = ?
           RETURNING content_revision`,
        )
        .bind(JSON.stringify(kept), body.message_id, channelId)
        .first<{ content_revision: number }>();
      if (!cleared) return apiError("Message not found", 404);
      scheduleSearchIndex(getEnv(), body.message_id, waitUntil);

      const update = {
        id: body.message_id,
        channel_id: channelId,
        content_revision: Number(cleared.content_revision),
        embeds: proxyEmbedsForDelivery(kept),
      };
      const { serverId: editServerId } = accessResult as {
        serverId: string | null;
      };
      if (editServerId) {
        await broadcastToServerMembers(editServerId, "MESSAGE_UPDATE", update);
      } else {
        await broadcastToChannel(channelId, "MESSAGE_UPDATE", update);
      }
      return apiSuccess(update);
    }

    // Normal content edit
    const update = await editMessage(
      db,
      channelId,
      userId,
      body.message_id,
      body.content!,
    );
    scheduleSearchIndex(getEnv(), update.id, waitUntil);
    const postprocessingTask = {
      messageId: update.id,
      channelId,
      revision: update.content_revision,
      notify: false,
    } as const;
    const { serverId: editServerId } = accessResult as {
      serverId: string | null;
    };
    if (editServerId) {
      await broadcastToServerMembers(editServerId, "MESSAGE_UPDATE", update);
    } else {
      await broadcastToChannel(channelId, "MESSAGE_UPDATE", update);
    }
    scheduleMessagePostprocessing(getEnv(), postprocessingTask, waitUntil, {
      outboxRecorded: true,
    });
    return apiSuccess(update);
  } catch (e) {
    if (e instanceof ServiceError) {
      return apiError(e.message, e.status, e.code);
    }
    throw e;
  }
};

function parseEmbeds(value: string | null): EmbedInfo[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as EmbedInfo[]) : [];
  } catch {
    return [];
  }
}

// DELETE /api/channels/:id/messages — delete a message
export const DELETE = async ({ request, params }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;

  const { id: channelId } = params;

  const accessResult = await requireChannelAccess(userId, channelId);
  if (accessResult instanceof Response) return accessResult;

  const body = await validateBody(request, messageDeleteSchema);
  if (body instanceof Response) return body;

  if (!body.message_id) {
    return apiError("message_id required", 400);
  }

  const db = getDB();

  // Check moderator permission for non-own messages
  const { serverId } = accessResult as { serverId: string | null };
  let hasModPerm = false;
  if (serverId) {
    const perms = await getUserChannelPermissions(serverId, channelId, userId);
    hasModPerm =
      perms !== null && hasPermission(perms, PERMISSIONS.MANAGE_MESSAGES);
  }

  try {
    const bucket = getBucket();
    const fileKeys = await deleteMessage(
      db,
      channelId,
      body.message_id,
      userId,
      hasModPerm,
    );
    scheduleSearchIndex(getEnv(), body.message_id, waitUntil);

    for (const fileKey of fileKeys) {
      try {
        await bucket.delete(fileKey);
      } catch (cleanupError) {
        logger.error("message_attachment_delete_cleanup_failed", {
          channelId,
          messageId: body.message_id,
          fileKey,
          error:
            cleanupError instanceof Error
              ? cleanupError.message
              : String(cleanupError),
        });
        try {
          await recordR2CleanupFailure(db, fileKey, cleanupError);
        } catch (queueError) {
          logger.error("message_attachment_delete_cleanup_record_failed", {
            channelId,
            messageId: body.message_id,
            fileKey,
            error:
              queueError instanceof Error
                ? queueError.message
                : String(queueError),
          });
        }
        try {
          scheduleR2Cleanup(getEnv(), fileKey, waitUntil);
        } catch (scheduleError) {
          logger.error("message_attachment_delete_cleanup_schedule_failed", {
            channelId,
            messageId: body.message_id,
            fileKey,
            error:
              scheduleError instanceof Error
                ? scheduleError.message
                : String(scheduleError),
          });
        }
      }
    }

    if (serverId) {
      await broadcastToServerMembers(serverId, "MESSAGE_DELETE", {
        id: body.message_id,
        channel_id: channelId,
      });
    } else {
      await broadcastToChannel(channelId, "MESSAGE_DELETE", {
        id: body.message_id,
        channel_id: channelId,
      });
    }

    return apiSuccess({ deleted: true });
  } catch (e) {
    if (e instanceof ServiceError) {
      return apiError(e.message, e.status, e.code);
    }
    throw e;
  }
};

export const Route = createFileRoute("/api/channels/$id/messages")({
  server: {
    handlers: {
      GET,
      POST,
      PATCH,
      DELETE,
    },
  },
});
