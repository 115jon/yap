// GET /api/bootstrap on the Effect edge: what a native client asks for as it
// starts, in one request and after one auth check. Each part is the body of
// the endpoint it stands for, built by the same service function, so a client
// feeds a part to the decoder it already has for that endpoint:
//
//   me             GET /api/users/me
//   servers        GET /api/servers
//   readStates     GET /api/read-states
//   notifications  GET /api/notifications?limit=100&unread=true
//   dms            GET /api/dms
//   friends        GET /api/friends
//   notifySettings GET /api/notification-settings
//   channelsByServer  server id -> the body of GET /api/servers/:id/channels,
//                  for every server the caller is in (a server whose tree is
//                  empty to them is left out, so a client asks for it itself)
//   active         the open server: channels (the same tree as above),
//                  members (.../members) and the newest page of one text
//                  channel (GET /api/channels/:id/messages), when there is one
//
// `?server=` names the server to open and `?channel=` the channel in it; a
// server the caller is not in, or none, opens their first (as a client with
// no saved place does), and a channel that is not a text channel they can see
// opens the server's first text channel in the order clients sort the tree.

import { Effect, type Layer } from "effect";

import { apiSuccess } from "@/lib/api-helpers";
import { Database } from "@/server/bindings";
import { runRoute, type RouteServices } from "@/server/edge";
import { service } from "@/server/errors";
import { signedInUserId } from "@/server/kova-auth";
import {
  fetchServerMembers,
  fetchUserServers,
  fetchVisibleChannels,
  type ServerChannels,
} from "@/services/boot-reads.service";
import {
  listMessages,
  normalizeMessageLimit,
} from "@/services/message.service";
import { listNotificationSettings } from "@/services/notification-settings.service";
import { listNotifications } from "@/services/notification.service";
import { listDMs, listRelationships } from "@/services/social.service";
import { fetchReadStates } from "@/services/user.service";
import { readMe } from "@/routes/api/users/me";

/** The page a client asks for when it opens a channel. */
const PAGE_LIMIT = 50;
/** The inbox a client loads at boot (`?limit=100&unread=true`). */
const NOTIFICATION_LIMIT = 100;

/** A server's tree, as `GET /api/servers/:id/channels` answers with it. */
type Channels = Omit<ServerChannels, "isMember">;

/** Each server's tree, already started, by server id. */
type Trees = ReadonlyMap<string, Promise<ServerChannels>>;

/**
 * The first text channel in the order clients show the tree: by category
 * rank (channels with no category first), then category, then position.
 */
export function firstTextChannel(channels: Channels): string | undefined {
  const rankOf = new Map(
    channels.categories.map((category) => [
      category.id,
      Number(category.rank ?? 0),
    ]),
  );
  const keyOf = (channel: Channels["channels"][number]) => {
    const categoryId =
      typeof channel.category_id === "string" ? channel.category_id : null;
    return {
      rank: categoryId === null ? -1 : (rankOf.get(categoryId) ?? -1),
      categoryId,
      position: Number(channel.position ?? 0),
    };
  };
  const compare = (
    a: Channels["channels"][number],
    b: Channels["channels"][number],
  ) => {
    const [x, y] = [keyOf(a), keyOf(b)];
    if (x.rank !== y.rank) return x.rank - y.rank;
    if (x.categoryId !== y.categoryId) {
      if (x.categoryId === null) return -1;
      if (y.categoryId === null) return 1;
      return x.categoryId < y.categoryId ? -1 : 1;
    }
    return x.position - y.position;
  };
  return channels.channels
    .filter((channel) => channel.channel_type === "text")
    .sort(compare)[0]?.id;
}

/**
 * The trees by server id. A tree with no visible channel is left out: it is
 * what a server the caller has just left reads as, and it must not hand out
 * that server's categories.
 */
async function visibleTrees(trees: Trees): Promise<Record<string, Channels>> {
  const entries = await Promise.all(
    [...trees].map(async ([id, tree]) => [id, await tree] as const),
  );
  return Object.fromEntries(
    entries
      .filter(([, tree]) => tree.channels.length > 0)
      .map(([id, { categories, channels }]) => [id, { categories, channels }]),
  );
}

/** The open server's tree, members and newest page; undefined when none opens. */
async function loadActive(
  db: D1Database,
  userId: string,
  servers: ReadonlyArray<Record<string, unknown>>,
  trees: Trees,
  wantedServer: string | null,
  wantedChannel: string | null,
) {
  const server =
    servers.find((s) => s.id === wantedServer) ??
    (servers.length > 0 ? servers[0] : undefined);
  if (!server || typeof server.id !== "string") return undefined;
  const serverId = server.id;

  // The tree's batch reads membership too: nothing only members may see
  // (the members list) goes out before it says so.
  const tree = trees.get(serverId);
  if (tree === undefined) return undefined;
  const { isMember, ...channels } = await tree;
  if (!isMember) return undefined;

  const textIds = new Set(
    channels.channels
      .filter((channel) => channel.channel_type === "text")
      .map((channel) => channel.id),
  );
  const channelId =
    wantedChannel !== null && textIds.has(wantedChannel)
      ? wantedChannel
      : (firstTextChannel(channels) ?? null);

  const [members, page] = await Promise.all([
    fetchServerMembers(db, serverId),
    channelId === null
      ? Promise.resolve(null)
      : listMessages(db, channelId, userId, {
          limit: normalizeMessageLimit(PAGE_LIMIT),
        }),
  ]);

  return {
    serverId,
    channelId,
    channels,
    members,
    // The shape `GET /api/channels/:id/messages` answers with.
    messages:
      page === null
        ? null
        : {
            messages: page.messages,
            hasMoreBefore: page.hasMoreBefore,
            hasMoreAfter: page.hasMoreAfter,
          },
  };
}

/** GET /api/bootstrap */
const bootstrap = Effect.fn("bootstrap.get")(function* (request: Request) {
  const userId = yield* signedInUserId(request);
  const db = yield* Database;
  const query = new URL(request.url).searchParams;
  const wantedServer = query.get("server") || null;
  const wantedChannel = query.get("channel") || null;

  const outcome = yield* service(async () => {
    // Everything that does not wait on anything else starts at once; the
    // trees and the open server follow the server list and run alongside
    // the rest.
    const servers = fetchUserServers(db, userId);
    const trees = servers.then((list): Trees => {
      const started = new Map<string, Promise<ServerChannels>>();
      for (const server of list) {
        if (typeof server.id === "string") {
          started.set(server.id, fetchVisibleChannels(db, server.id, userId));
        }
      }
      return started;
    });
    const [me, rest, channelsByServer, active] = await Promise.all([
      readMe(request, db, userId),
      Promise.all([
        servers,
        fetchReadStates(db, userId),
        listNotifications(db, userId, {
          limit: NOTIFICATION_LIMIT,
          unreadOnly: true,
        }),
        listDMs(db, userId),
        listRelationships(db, userId),
        listNotificationSettings(db, userId),
      ]),
      trees.then(visibleTrees),
      Promise.all([servers, trees]).then(([list, started]) =>
        loadActive(db, userId, list, started, wantedServer, wantedChannel),
      ),
    ]);
    return { me, rest, channelsByServer, active };
  });

  // No profile (sign-ups paused, nothing to sync): the answer `/api/users/me`
  // gives, for the client to act on as it does for that call.
  if (outcome.me instanceof Response) return outcome.me;

  const [servers, readStates, notifications, dms, friends, settings] =
    outcome.rest;
  return apiSuccess({
    me: outcome.me,
    servers,
    readStates,
    notifications,
    dms,
    friends,
    notifySettings: { settings, server_time: new Date().toISOString() },
    channelsByServer: outcome.channelsByServer,
    ...(outcome.active ? { active: outcome.active } : {}),
  });
});

/** The handlers, on the given services (the live ones by default). */
export function bootstrapRoutes(services?: Layer.Layer<RouteServices>) {
  return {
    GET: ({ request }: { request: Request }) =>
      runRoute("bootstrap.get", request, bootstrap(request), services),
  };
}
