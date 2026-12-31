import { createFileRoute } from "@tanstack/react-router";
import { waitUntil } from "cloudflare:workers";

import {
  apiError,
  apiSuccess,
  getDB,
  getEnv,
  requireAuth,
} from "@/lib/api-helpers";
import { scheduleSearchPurge } from "@/lib/background-tasks";
import { PERMISSIONS } from "@/lib/permissions";
import { requireChannelPermission } from "@/lib/require-permission";
import { ServiceError } from "@/lib/service-error";
import { validateBody } from "@/lib/validate-body";
import { Schema } from "effect";
import { deleteChannel, updateChannel } from "@/services/channel.service";
import { executeAuditLog, executeBroadcast } from "@/services/service-helpers";
import { endServerCallsAfterResponse } from "@/services/user-sockets.service";

const channelUpdateSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  allow_public_shares: Schema.optional(Schema.NullOr(Schema.Boolean)),
});

// PATCH /api/channels/:id — update channel name/description
export const PATCH = async ({ request, params }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;
  const { id: channelId } = params;

  const db = getDB();

  const channel = (await db
    .prepare(`SELECT server_id FROM channels WHERE id = ?`)
    .bind(channelId)
    .first()) as { server_id: string } | null;

  if (!channel) {
    return apiError("Channel not found", 404);
  }

  const permResult = await requireChannelPermission(
    channel.server_id,
    channelId,
    userId,
    PERMISSIONS.MANAGE_CHANNELS,
  );
  if (permResult instanceof Response) return permResult;

  try {
    const body = await validateBody(request, channelUpdateSchema);
    if (body instanceof Response) return body;
    const { name, description, allow_public_shares } = body;

    if (
      name === undefined &&
      description === undefined &&
      allow_public_shares === undefined
    ) {
      return apiError("Nothing to update", 400);
    }

    const result = await updateChannel(db, channelId, userId, {
      name,
      description,
      allow_public_shares,
    });

    await executeBroadcast(result.broadcast);
    await executeAuditLog(db, result.auditLog);

    return apiSuccess(result.channel);
  } catch (e) {
    if (e instanceof ServiceError) {
      return Response.json(
        { error: e.message, code: e.code },
        { status: e.status },
      );
    }
    throw e;
  }
};

// DELETE /api/channels/:id — delete a channel
const DELETE = async ({ request: _request, params }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;
  const { id: channelId } = params;

  const db = getDB();

  // We need the serverId to check permissions, which deleteChannel also fetches.
  // Quick pre-check: get channel to find serverId
  const channel = (await db
    .prepare(`SELECT server_id FROM channels WHERE id = ?`)
    .bind(channelId)
    .first()) as { server_id: string } | null;

  if (!channel) {
    return apiError("Channel not found", 404);
  }

  // Verify MANAGE_CHANNELS permission
  const permResult = await requireChannelPermission(
    channel.server_id,
    channelId,
    userId,
    PERMISSIONS.MANAGE_CHANNELS,
  );
  if (permResult instanceof Response) return permResult;

  try {
    const result = await deleteChannel(db, channelId);

    // Fill in the actorId for audit log
    result.auditLog.actorId = userId;

    await executeBroadcast(result.broadcast);
    if (result.auditLog.changes?.channel_type === "voice") {
      endServerCallsAfterResponse(
        getEnv(),
        db,
        result.serverId,
        null,
        waitUntil,
        [channelId],
        "This channel was deleted",
      );
    }
    await executeAuditLog(db, result.auditLog);
    scheduleSearchPurge(getEnv(), [channelId], waitUntil);

    return apiSuccess({ success: true });
  } catch (e) {
    if (e instanceof ServiceError) {
      return Response.json(
        { error: e.message, code: e.code },
        { status: e.status },
      );
    }
    throw e;
  }
};

export const Route = createFileRoute("/api/channels/$id")({
  server: {
    handlers: {
      PATCH,
      DELETE,
    },
  },
});
