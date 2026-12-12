import { createFileRoute } from "@tanstack/react-router";
import { waitUntil } from "cloudflare:workers";

import { searchAdminUserIds } from "@/lib/admin-users";
import {
  apiError,
  apiSuccess,
  getDB,
  getEnv,
  requireAuth,
} from "@/lib/api-helpers";
import { startSearchBackfill } from "@/lib/background-tasks";
import { postgresEnabled } from "@/server/postgres";
import { readSearchIndexStatus } from "@/services/message-search-index.service";

/**
 * POST /api/admin/search/backfill: index every existing message into the
 * Postgres search index. The first page is queued; each page queues the
 * next, and the last records the D1 search generation it started from, which
 * is what lets search use the index. Search admins only
 * (SEARCH_ADMIN_USER_IDS). Safe to run again. Answers 409 while a backfill
 * started less than 30 minutes ago is still running; `?force=1` starts anyway.
 */
export const POST = async ({ request }: { request: Request }) => {
  const authResult = await requireAuth(request);
  if (authResult instanceof Response) return authResult;

  const env = getEnv();
  if (!searchAdminUserIds(env).has(authResult.userId)) {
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
  const force = new URL(request.url).searchParams.get("force") === "1";
  const started = await startSearchBackfill(env, { force });
  if (started === "running") {
    return apiError(
      "A search backfill is already running. Add ?force=1 to start another.",
      409,
      "SEARCH_BACKFILL_RUNNING",
      request,
    );
  }
  if (started === "unavailable") {
    return apiError(
      "The background task queue is unavailable.",
      409,
      "QUEUE_UNAVAILABLE",
      request,
    );
  }
  return apiSuccess({ started: true }, 202, request);
};

/**
 * GET /api/admin/search/backfill: where the index stands. `generation` is
 * D1's search generation, `running_since` the start of a backfill that has
 * not finished, `complete_generation` what Postgres was last backfilled to
 * (null when Postgres is off). Search uses the index while the two
 * generations are equal.
 */
export const GET = async ({ request }: { request: Request }) => {
  const authResult = await requireAuth(request);
  if (authResult instanceof Response) return authResult;

  const env = getEnv();
  if (!searchAdminUserIds(env).has(authResult.userId)) {
    return apiError(
      "Only admins can read the search backfill status.",
      403,
      "SEARCH_BACKFILL_FORBIDDEN",
      request,
    );
  }

  const status = await readSearchIndexStatus(
    {
      DB: getDB(),
      PG: env.PG,
      POSTGRES_ENABLED: env.POSTGRES_ENABLED,
      POSTGRES_DEV: env.POSTGRES_DEV,
    },
    waitUntil,
  );
  return apiSuccess(status, 200, request);
};

export const Route = createFileRoute("/api/admin/search/backfill")({
  server: {
    handlers: {
      GET,
      POST,
    },
  },
});
