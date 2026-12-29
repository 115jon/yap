import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";

import {
  apiError,
  apiSuccess,
  getDB,
  requireAuth,
  setGatewayStatus,
} from "@/lib/api-helpers";
import { looseStruct, withDefault } from "@/lib/schema";
import { ServiceError } from "@/lib/service-error";
import { validateBody } from "@/lib/validate-body";
import { getPresence, updatePresence } from "@/services/presence.service";
import { executeBroadcast } from "@/services/service-helpers";

const presenceUpdateSchema = looseStruct({
  status: withDefault(Schema.String, ""),
  custom_status: Schema.optional(Schema.NullOr(Schema.String)),
});

// GET /api/presence — fetch current user's presence
const GET = async ({ request, params: _params }: any) => {
  const authResult = await requireAuth(request);
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;

  const db = getDB();
  const result = await getPresence(db, userId);

  return apiSuccess(result);
};

// POST /api/presence — update user's presence status
export const POST = async ({ request, params: _params }: any) => {
  const authResult = await requireAuth(request);
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;

  const bodyResult = await validateBody(request, presenceUpdateSchema, request);
  if (bodyResult instanceof Response) return bodyResult;
  const body = bodyResult;

  const db = getDB();

  try {
    const result = await updatePresence(db, userId, {
      status: body.status,
      custom_status: body.custom_status,
    });

    // First the user's own sessions; also when the row already had the
    // status, since theirs may differ.
    const applied = await setGatewayStatus(userId, result.status);
    // Otherwise a newer status replaced it.
    if (applied === null || applied === result.status) {
      for (const broadcast of result.broadcasts) {
        await executeBroadcast(broadcast);
      }
    }
    if (applied === null) {
      return apiError(
        "Your status is saved, but others may still see the old one",
        503,
        "STATUS_NOT_APPLIED",
      );
    }

    return apiSuccess({
      status: applied,
      custom_status: result.custom_status,
    });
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

export const Route = createFileRoute("/api/presence")({
  server: {
    handlers: {
      GET,
      POST,
    },
  },
});
