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
import { isSchemaError } from "@/lib/schema-error";
import { Database } from "@/server/bindings";
import { runRoute, type RouteServices } from "@/server/edge";
import { service } from "@/server/errors";
import { signedInUserId } from "@/server/kova-auth";
import { timingFor, type TimingCollector } from "@/server/timing";
import {
  fetchServerMembers,
  fetchUserServers,
  fetchVisibleChannels,
  parseServerTrees,
  serverTreesStatements,
  type ServerChannels,
} from "@/services/boot-reads.service";
import {
  messagePageStatements,
  normalizeMessageLimit,
  parseMessagePage,
  listMessages,
} from "@/services/message.service";
import {
  listNotificationSettings,
  notificationSettingsStatement,
  parseNotificationSettings,
} from "@/services/notification-settings.service";
import {
  buildNotificationList,
  listNotifications,
  notificationChannels,
  notificationsPageStatement,
  parseUnreadByChannel,
  unreadByChannelStatement,
} from "@/services/notification.service";
import {
  parseUserServers,
  parseServerMembers,
  serverMembersStatement,
  userServersStatement,
} from "@/services/server.service";
import {
  dmChannelIdsStatement,
  dmListStatement,
  listDMs,
  listRelationships,
  parseDMs,
  parseRelationships,
  relationshipsStatement,
} from "@/services/social.service";
import {
  fetchReadStates,
  meStatements,
  parseMe,
  parseReadStates,
  readStateStatements,
} from "@/services/user.service";
import { readMe } from "@/routes/api/users/me";

/** The page a client asks for when it opens a channel. */
const PAGE_LIMIT = 50;
/** The inbox a client loads at boot (`?limit=100&unread=true`). */
const NOTIFICATION_LIMIT = 100;

/** A server's tree, as `GET /api/servers/:id/channels` answers with it. */
type Channels = Omit<ServerChannels, "isMember">;

/** Each server's tree, by server id. */
type Trees = ReadonlyMap<string, ServerChannels>;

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
function visibleTreesOf(
  trees: ReadonlyMap<string, ServerChannels>,
): Record<string, Channels> {
  return Object.fromEntries(
    [...trees]
      .filter(([, tree]) => tree.channels.length > 0)
      .map(([id, { categories, channels }]) => [id, { categories, channels }]),
  );
}

/**
 * The server and channel to open: the wanted server if the caller is in it,
 * else their first; the wanted channel if it is a text channel they can see,
 * else the server's first text channel. Undefined when none opens (no
 * server, or a tree that says the caller is not a member).
 */
function chooseActive(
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
  if (!tree.isMember) return undefined;
  const { isMember: _isMember, ...channels } = tree;

  const textIds = new Set(
    channels.channels
      .filter((channel) => channel.channel_type === "text")
      .map((channel) => channel.id),
  );
  const channelId =
    wantedChannel !== null && textIds.has(wantedChannel)
      ? wantedChannel
      : (firstTextChannel(channels) ?? null);
  return { serverId, channelId, channels };
}

/** The open server's members and newest page; undefined when none opens. */
async function loadActive(
  db: D1Database,
  userId: string,
  servers: ReadonlyArray<Record<string, unknown>>,
  trees: Trees,
  wantedServer: string | null,
  wantedChannel: string | null,
) {
  const chosen = chooseActive(servers, trees, wantedServer, wantedChannel);
  if (chosen === undefined) return undefined;
  const { serverId, channelId, channels } = chosen;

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

export type Outcome = {
  me: Awaited<ReturnType<typeof readMe>>;
  rest: readonly [
    ReadonlyArray<Record<string, unknown>>,
    Awaited<ReturnType<typeof fetchReadStates>>,
    Awaited<ReturnType<typeof listNotifications>>,
    Awaited<ReturnType<typeof listDMs>>,
    Awaited<ReturnType<typeof listRelationships>>,
    Awaited<ReturnType<typeof listNotificationSettings>>,
  ];
  channelsByServer: Record<string, Channels>;
  active: Awaited<ReturnType<typeof loadActive>>;
};

/**
 * The channels the caller can read: those of their trees (which already hold
 * only what their roles and overrides let them see) and every DM they are in
 * (`dmChannelIdsStatement`'s result). The same set `visibleChannelIds` finds
 * among any channels, from what the first batch read.
 */
export function readableChannelIds(
  trees: ReadonlyMap<string, ServerChannels>,
  dmChannelIds: D1Result<unknown> | undefined,
): Set<string> {
  const readable = new Set<string>();
  for (const tree of trees.values()) {
    for (const channel of tree.channels) readable.add(channel.id);
  }
  for (const row of dmChannelIds?.results ?? []) {
    const id = (row as { channel_id?: unknown }).channel_id;
    if (typeof id === "string") readable.add(id);
  }
  return readable;
}

/** The sizes of the statement groups of the first batch, in order. */
const FIRST_BATCH = {
  me: 4,
  servers: 1,
  readStates: 2,
  dms: 2,
  friends: 1,
  settings: 1,
  trees: 4,
} as const;

/** `results` cut into runs of the given sizes, in order. */
function slices<K extends string>(
  sizes: Readonly<Record<K, number>>,
  results: ReadonlyArray<D1Result<unknown>>,
): Record<K, D1Result<unknown>[]> {
  const out = {} as Record<K, D1Result<unknown>[]>;
  let at = 0;
  for (const key of Object.keys(sizes) as K[]) {
    out[key] = results.slice(at, at + sizes[key]);
    at += sizes[key];
  }
  return out;
}

/**
 * `statements` as one D1 batch. With a collector, its statements are counted
 * into the d1 entry of `Server-Timing` and the round trip is timed as the
 * phase `phase`.
 */
function runBatch(
  db: D1Database,
  timing: TimingCollector | undefined,
  phase: string,
  statements: D1PreparedStatement[],
): Promise<D1Result<unknown>[]> {
  if (timing === undefined) return db.batch(statements);
  timing.addStatements(statements.length);
  return timing.phase(phase, () => db.batch(statements));
}

/**
 * Everything bootstrap answers with in TWO D1 round trips. The first batch
 * holds every read that needs nothing from another: the profile, the
 * servers, the read states, the DMs, the friends, the notification settings, and the trees of every server
 * the caller is in. The second holds what the first decides: the open
 * server's members, the open channel's page, and the notifications page
 * (filtered to the channels the first batch showed the caller can read) with
 * each notification channel's unread count beside it.
 */
export async function loadInTwoTrips(
  request: Request,
  db: D1Database,
  userId: string,
  wantedServer: string | null,
  wantedChannel: string | null,
  timing?: TimingCollector,
): Promise<Outcome> {
  const first = slices(
    FIRST_BATCH,
    await runBatch(db, timing, "boot1", [
      ...meStatements(db, userId),
      userServersStatement(db, userId),
      ...readStateStatements(db, userId),
      dmListStatement(db, userId),
      dmChannelIdsStatement(db, userId),
      relationshipsStatement(db, userId),
      notificationSettingsStatement(db, userId),
      ...serverTreesStatements(db, userId),
    ]),
  );

  const servers = parseUserServers(first.servers[0]);
  const serverIds = servers.flatMap((server) =>
    typeof server.id === "string" ? [server.id] : [],
  );
  const trees = await parseServerTrees(db, userId, first.trees, serverIds);

  const readable = readableChannelIds(trees, first.dms[1]);

  const chosen = chooseActive(servers, trees, wantedServer, wantedChannel);
  const pagePlan =
    chosen?.channelId == null
      ? null
      : messagePageStatements(db, chosen.channelId, {
          limit: normalizeMessageLimit(PAGE_LIMIT),
        });
  const second = await runBatch(db, timing, "boot2", [
    notificationsPageStatement(
      db,
      userId,
      { limit: NOTIFICATION_LIMIT, unreadOnly: true },
      readable,
    ),
    unreadByChannelStatement(db, userId, { unreadOnly: true }),
    ...(chosen ? [serverMembersStatement(db, chosen.serverId)] : []),
    ...(pagePlan ? pagePlan.statements : []),
  ]);

  // The count and the list come from the same batch, so they agree.
  const unread = parseUnreadByChannel(second[1]);
  const visible = new Set(
    notificationChannels(unread).filter((id) => readable.has(id)),
  );
  const members = chosen
    ? parseServerMembers(second[2], { defaultStatus: "online" })
    : [];
  const page = pagePlan
    ? parseMessagePage(pagePlan, second.slice(3), userId)
    : null;

  return {
    me: await readMe(request, db, userId, async () => parseMe(first.me)),
    rest: [
      servers,
      parseReadStates(first.readStates),
      buildNotificationList(unread, visible, second[0]),
      parseDMs(first.dms[0]),
      parseRelationships(first.friends[0]),
      parseNotificationSettings(first.settings[0]),
    ],
    channelsByServer: visibleTreesOf(trees),
    active: chosen
      ? {
          serverId: chosen.serverId,
          channelId: chosen.channelId,
          channels: chosen.channels,
          members,
          messages:
            page === null
              ? null
              : {
                  messages: page.messages,
                  hasMoreBefore: page.hasMoreBefore,
                  hasMoreAfter: page.hasMoreAfter,
                },
        }
      : undefined,
  };
}

/** The same parts, read one service at a time (the way before the batch). */
export async function loadApart(
  request: Request,
  db: D1Database,
  userId: string,
  wantedServer: string | null,
  wantedChannel: string | null,
): Promise<Outcome> {
  // Everything that does not wait on anything else starts at once; the
  // trees and the open server follow the server list and run alongside
  // the rest.
  const servers = fetchUserServers(db, userId);
  const trees = servers.then(async (list): Promise<Trees> => {
    const started = list.flatMap((server) =>
      typeof server.id === "string"
        ? [[server.id, fetchVisibleChannels(db, server.id, userId)] as const]
        : [],
    );
    return new Map(
      await Promise.all(
        started.map(async ([id, tree]) => [id, await tree] as const),
      ),
    );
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
    trees.then(visibleTreesOf),
    Promise.all([servers, trees]).then(([list, resolved]) =>
      loadActive(db, userId, list, resolved, wantedServer, wantedChannel),
    ),
  ]);
  return { me, rest, channelsByServer, active };
}

/** GET /api/bootstrap */
const bootstrap = Effect.fn("bootstrap.get")(function* (request: Request) {
  const userId = yield* signedInUserId(request);
  const db = yield* Database;
  const query = new URL(request.url).searchParams;
  const wantedServer = query.get("server") || null;
  const wantedChannel = query.get("channel") || null;

  const timing = timingFor(request);
  const outcome = yield* service(async () => {
    try {
      return await loadInTwoTrips(
        request,
        db,
        userId,
        wantedServer,
        wantedChannel,
        timing,
      );
    } catch (error) {
      // A batch fails as a whole: a database missing something one read
      // needs (a column, a table) is read the slower way, one service at a
      // time, each of which copes with that. Any other failure is thrown
      // as it is: reading again would repeat the profile read's writes and
      // double the load on a database that is already struggling.
      if (!isSchemaError(error)) throw error;
      console.warn("bootstrap: batched read failed, reading apart", error);
      return await loadApart(request, db, userId, wantedServer, wantedChannel);
    }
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
