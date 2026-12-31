import { createFileRoute } from "@tanstack/react-router";
import { waitUntil } from "cloudflare:workers";
import { Schema } from "effect";

import {
  apiSuccess,
  broadcastToServerMembers,
  getDB,
  getEnv,
  requireAuth,
} from "@/lib/api-helpers";
import { looseStruct } from "@/lib/schema";
import { ServiceError } from "@/lib/service-error";
import { validateBody } from "@/lib/validate-body";
import { deleteRole, updateRole } from "@/services/role.service";
import { executeAuditLog } from "@/services/service-helpers";
import { recheckCallAccessAfterResponse } from "@/services/user-sockets.service";

export const roleUpdateBodySchema = looseStruct({
  name: Schema.optional(Schema.String),
  color: Schema.optional(Schema.NullOr(Schema.String)),
  permissions: Schema.optional(Schema.Finite),
  position: Schema.optional(Schema.Finite),
});

// PATCH /api/servers/:id/roles/:roleId — update a role
const PATCH = async ({ request, params }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;
  const { id: serverId, roleId } = params;

  const db = getDB();
  const bodyResult = await validateBody(request, roleUpdateBodySchema, request);
  if (bodyResult instanceof Response) return bodyResult;
  const updates = bodyResult;

  try {
    const result = await updateRole(db, serverId, roleId, userId, updates);

    // A role's permissions decide who may see which channel: tell the
    // gateway to drop what it cached about this server (nothing is sent on).
    await broadcastToServerMembers(serverId, "ACCESS_INVALIDATE", {
      server_id: serverId,
    });
    if (updates.permissions !== undefined) {
      recheckCallAccessAfterResponse(getEnv(), db, serverId, waitUntil);
    }
    if (result.auditLog) {
      await executeAuditLog(db, result.auditLog);
    }

    return apiSuccess({ updated: true });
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

// DELETE /api/servers/:id/roles/:roleId — delete a role
const DELETE = async ({ request: _request, params }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;
  const { id: serverId, roleId } = params;

  const db = getDB();

  try {
    const result = await deleteRole(db, serverId, roleId, userId);

    // Members lose the role's permissions: see PATCH.
    await broadcastToServerMembers(serverId, "ACCESS_INVALIDATE", {
      server_id: serverId,
    });
    recheckCallAccessAfterResponse(getEnv(), db, serverId, waitUntil);
    await executeAuditLog(db, result.auditLog);

    return apiSuccess({ deleted: true });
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

export const Route = createFileRoute("/api/servers/$id/roles/$roleId")({
  server: {
    handlers: {
      PATCH,
      DELETE,
    },
  },
});
