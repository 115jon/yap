import { createFileRoute } from "@tanstack/react-router";

import { apiError, apiSuccess, getDB, requireAuth } from "@/lib/api-helpers";
import { ServiceError } from "@/lib/service-error";
import { fetchServerMembers } from "@/services/boot-reads.service";

// GET /api/servers/:id/members — list server members
export const GET = async ({ request, params }: any) => {
  const authResult = await requireAuth(request);
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;
  const { id: serverId } = params;

  const db = getDB();

  // Verify membership (security check — always hits D1)
  const member = await db
    .prepare(`SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ?`)
    .bind(serverId, userId)
    .first();

  if (!member) {
    return apiError("Not a member", 403);
  }

  // Cache-aside: member list for this server (2min TTL since it changes more)
  try {
    return apiSuccess(await fetchServerMembers(db, serverId));
  } catch (e) {
    if (e instanceof ServiceError) return apiError(e.message, e.status);
    throw e;
  }
};

export const Route = createFileRoute("/api/servers/$id/members")({
  server: {
    handlers: {
      GET,
    },
  },
});
