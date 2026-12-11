import { createFileRoute } from "@tanstack/react-router";

import { adminUserIds } from "@/lib/admin-users";
import { apiError, apiSuccess, getEnv, requireAuth } from "@/lib/api-helpers";
import { startSearchBackfill } from "@/lib/background-tasks";
import { postgresEnabled } from "@/server/postgres";

/**
 * POST /api/admin/search/backfill: index every existing message into the
 * Postgres search index. The first page is queued; each page queues the
 * next, and the last marks the index complete (search then uses it).
 * Admins only (COLLECTIBLES_ADMIN_USER_IDS). Safe to run again.
 */
export const POST = async ({ request }: { request: Request }) => {
  const authResult = await requireAuth(request);
  if (authResult instanceof Response) return authResult;

  const env = getEnv();
  if (!adminUserIds(env).has(authResult.userId)) {
    return apiError(
      "Only admins can start a search backfill.",
      403,
      "SEARCH_BACKFILL_FORBIDDEN",
      request,
    );
  }

  if (!postgresEnabled(env)) {
    return apiError(
      "Postgres search is disabled.",
      409,
      "POSTGRES_DISABLED",
      request,
    );
  }
  if (!(await startSearchBackfill(env))) {
    return apiError(
      "The background task queue is unavailable.",
      409,
      "QUEUE_UNAVAILABLE",
      request,
    );
  }
  return apiSuccess({ started: true }, 202, request);
};

export const Route = createFileRoute("/api/admin/search/backfill")({
  server: {
    handlers: {
      POST,
    },
  },
});
