import { createFileRoute } from "@tanstack/react-router";
import { waitUntil } from "cloudflare:workers";

import {
  apiError,
  apiSuccess,
  getDB,
  getEnv,
  requireAuth,
} from "@/lib/api-helpers";
import { ServiceError } from "@/lib/service-error";
import { kickMember, leaveServer } from "@/services/server.service";
import { executeAuditLog, executeBroadcast } from "@/services/service-helpers";
import { endServerCallsAfterResponse } from "@/services/user-sockets.service";

// PATCH /api/servers/:id/members/:userId — update a member's role
// DEPRECATED for RBAC system. Role updates handled in PUT /api/servers/:id/members/:userId/roles
const PATCH = async ({ request: _request, params: _params }: any) => {
  return apiError(
    "Deprecated. Use /api/servers/:id/members/:userId/roles",
    400,
  );
};

// DELETE /api/servers/:id/members/:userId — kick a member
// DELETE /api/servers/:id/members/@me — leave the server (the owner cannot)
export const DELETE = async ({ request: _request, params }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId: actorId } = authResult;

  const { id: serverId, userId: targetUserId } = params;
  const db = getDB();

  try {
    if (targetUserId === "@me") {
      const result = await leaveServer(db, serverId, actorId);

      for (const broadcast of result.broadcasts) {
        await executeBroadcast(broadcast);
      }
      endServerCallsAfterResponse(getEnv(), db, serverId, actorId, waitUntil);

      return apiSuccess({ left: true });
    }

    const result = await kickMember(db, serverId, actorId, targetUserId);

    // Execute side effects
    for (const broadcast of result.broadcasts) {
      await executeBroadcast(broadcast);
    }
    endServerCallsAfterResponse(
      getEnv(),
      db,
      serverId,
      targetUserId,
      waitUntil,
    );
    await executeAuditLog(db, result.auditLog);

    return apiSuccess({ kicked: true });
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

export const Route = createFileRoute("/api/servers/$id/members/$userId")({
  server: {
    handlers: {
      PATCH,
      DELETE,
    },
  },
});
