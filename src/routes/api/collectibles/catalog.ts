import { createFileRoute } from "@tanstack/react-router";

import { apiError, apiSuccess, getDB, requireAuth } from "@/lib/api-helpers";
import { getCollectiblesCatalog } from "@/lib/collectibles-catalog";

/**
 * The cached catalog, for everyone alike. Only the off-Cloudflare fetcher's
 * ingest keeps it current; a stale copy is served as-is and never refreshed
 * from here. Forcing a refresh lives in the admin console only.
 */
export const GET = async ({ request }: { request: Request }) => {
  const authResult = await requireAuth(request);
  if (authResult instanceof Response) return authResult;

  try {
    const catalog = await getCollectiblesCatalog(getDB());
    return apiSuccess({ catalog }, 200, request);
  } catch {
    return apiError(
      "Unable to load collectibles catalog",
      503,
      "COLLECTIBLES_CATALOG_UNAVAILABLE",
      request,
    );
  }
};

export const Route = createFileRoute("/api/collectibles/catalog")({
  server: {
    handlers: {
      GET,
    },
  },
});
