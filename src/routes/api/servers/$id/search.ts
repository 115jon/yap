import { createFileRoute } from "@tanstack/react-router";
import { waitUntil } from "cloudflare:workers";

import {
  apiError,
  apiSuccess,
  getReplicaReadDB,
  getEnv,
  requireAuth,
} from "@/lib/api-helpers";
import { logReplicaRead } from "@/lib/d1-replica-log";
import { parseSearchParams } from "@/lib/message-search";
import {
  getVisibleChannels,
  parseServerVisibility,
  serverVisibilityStatements,
} from "@/lib/require-permission";
import { postgresEnabled } from "@/server/postgres";
import { searchMessages } from "@/services/message-search.service";
import {
  parseSearchGeneration,
  searchGenerationStatement,
} from "@/services/message-search-index.service";
import { pgTextSearch } from "@/services/message-search-pg";

// GET /api/servers/:id/search?q=&from=&mentions=&in=&has=&before=&after=&pinned=&sort=&limit=&offset=
// Searches only the channels the caller can view. See lib/message-search.ts
// for the parameter grammar.
export const GET = async ({ request, params }: any) => {
  const authResult = await requireAuth();
  if (authResult instanceof Response) return authResult;
  const { userId } = authResult;
  const { id: serverId } = params;

  // Search reads may trail the primary by a moment: a just-removed member can
  // still search briefly, a just-added one may get a 403 first.
  const db = getReplicaReadDB();

  // One D1 round trip: membership, roles and overrides, the channel ids and,
  // when Postgres search is on, the index generation.
  const env = getEnv();
  const readGeneration = postgresEnabled(env);
  const visibilityReads = serverVisibilityStatements(db, serverId, userId);
  const results = await db.batch([
    ...visibilityReads,
    db.prepare(`SELECT id FROM channels WHERE server_id = ?`).bind(serverId),
    ...(readGeneration ? [searchGenerationStatement(db)] : []),
  ]);
  logReplicaRead("servers.search", results[0]?.meta);
  const visibility = parseServerVisibility(
    results.slice(0, visibilityReads.length),
  );
  if (!visibility.isMember) {
    return apiError("Not a member", 403);
  }

  const parsed = parseSearchParams(new URL(request.url).searchParams);
  if (!parsed.ok) {
    return apiError(parsed.error, 400);
  }

  const channels = (
    (results[visibilityReads.length]?.results ?? []) as Array<{ id: unknown }>
  ).map((row) => ({ id: String(row.id) }));
  const visible = await getVisibleChannels(
    serverId,
    userId,
    channels,
    visibility,
    db,
  );

  // No generation row: the search reads (and fails on) it itself, then D1 answers.
  let generation: string | undefined;
  const generationResult = results[visibilityReads.length + 1];
  if (readGeneration && generationResult) {
    try {
      generation = parseSearchGeneration(generationResult);
    } catch {
      generation = undefined;
    }
  }

  const result = await searchMessages(
    db,
    { serverId, channelIds: visible.map((channel) => channel.id) },
    parsed.query,
    { textSearch: pgTextSearch(env, db, waitUntil, generation) },
  );

  return apiSuccess(result);
};

export const Route = createFileRoute("/api/servers/$id/search")({
  server: {
    handlers: {
      GET,
    },
  },
});
