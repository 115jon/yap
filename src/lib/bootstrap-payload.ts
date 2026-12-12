// ── bootstrap payload ────────────────────────────────────────────────────────
// Reads the body of `GET /api/bootstrap`: the startup data the chat app would
// otherwise fetch one endpoint at a time. Each part is the body of the
// endpoint it stands for (see src/server/routes/bootstrap.ts), so the store
// feeds it to the loader it already has for that endpoint.
//
// The check is structural: every part the client uses is there and has the
// shape its loader reads. Items keep the fields the server sent, as they do
// when the endpoints are fetched one by one. A body that fails the check is
// `undefined`, and the caller loads the parts one by one instead.
//
// No effect Schema here: this runs in the chat client (see persisted-guard).

import {
  isRecord,
  readBoolean,
  readObject,
  readString,
  required,
  type Read,
} from "@/lib/persisted-guard";
import type {
  Category,
  Channel,
  Message,
  Relationship,
  Server,
  User,
} from "@/lib/types";

/** A server's channel tree, as `GET /api/servers/:id/channels` answers. */
export interface BootstrapChannelTree {
  channels: Channel[];
  categories: Category[];
}

/** The newest page of a channel, as `GET /api/channels/:id/messages` answers. */
export interface BootstrapMessagePage {
  messages: Message[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

/** The server the bootstrap opened: its tree, members and newest page. */
export interface BootstrapActive {
  serverId: string;
  channelId: string | null;
  channels: BootstrapChannelTree;
  members: Array<{ user: User; role: number }>;
  messages: BootstrapMessagePage | null;
}

export interface BootstrapReadStates {
  read_states: Array<{ channel_id: string; last_read_at: string }>;
  last_messages: Array<{ channel_id: string; last_message_at: string }>;
}

export interface BootstrapPayload {
  /** The body of `GET /api/users/me`. */
  me: Record<string, unknown> & { id: string };
  servers: Server[];
  readStates: BootstrapReadStates;
  dms: Array<{ id: string; name: string; recipient: User }>;
  friends: Relationship[];
  notifySettings: { settings: unknown[]; server_time?: string };
  channelsByServer: Record<string, BootstrapChannelTree>;
  active?: BootstrapActive;
}

/** An array whose every item `item` accepts; one bad item rejects it all. */
function readEvery<T>(item: Read<T>): Read<T[]> {
  return (value) => {
    if (!Array.isArray(value)) return undefined;
    const items: T[] = [];
    for (const entry of value) {
      const read = item(entry);
      if (read === undefined) return undefined;
      items.push(read);
    }
    return items;
  };
}

/** A plain object with a string `id`, kept as sent and typed as `T`. */
function readEntity<T>(): Read<T> {
  return (value) =>
    isRecord(value) && typeof value.id === "string"
      ? (value as unknown as T)
      : undefined;
}

/** A plain object, kept as sent and typed as `T`. */
function readRecordAs<T>(): Read<T> {
  return (value) => (isRecord(value) ? (value as unknown as T) : undefined);
}

const readTree = readObject<BootstrapChannelTree>({
  channels: required(readEvery(readEntity<Channel>())),
  categories: required(readEvery(readEntity<Category>())),
});

const readMessagePage = readObject<BootstrapMessagePage>({
  messages: required(readEvery(readEntity<Message>())),
  hasMoreBefore: required(readBoolean),
  hasMoreAfter: required(readBoolean),
});

const readMember: Read<{ user: User; role: number }> = (value) =>
  isRecord(value) && isRecord(value.user) && typeof value.user.id === "string"
    ? (value as unknown as { user: User; role: number })
    : undefined;

const readMembers = readEvery(readMember);

// By hand: `required` takes null for missing, and two of these keys are null
// when the open server has no text channel.
const readActive: Read<BootstrapActive> = (value) => {
  if (!isRecord(value)) return undefined;
  const serverId = readString(value.serverId);
  const channelId =
    value.channelId === null ? null : readString(value.channelId);
  const channels = readTree(value.channels);
  const members = readMembers(value.members);
  const messages =
    value.messages === null ? null : readMessagePage(value.messages);
  if (
    serverId === undefined ||
    channelId === undefined ||
    channels === undefined ||
    members === undefined ||
    messages === undefined
  ) {
    return undefined;
  }
  return { serverId, channelId, channels, members, messages };
};

const readReadStates = readObject<BootstrapReadStates>({
  read_states: required(
    readEvery(
      readObject({
        channel_id: required(readString),
        last_read_at: required(readString),
      }),
    ),
  ),
  last_messages: required(
    readEvery(
      readObject({
        channel_id: required(readString),
        last_message_at: required(readString),
      }),
    ),
  ),
});

const readNotifySettings = readObject<BootstrapPayload["notifySettings"]>({
  settings: required(readEvery<unknown>((value) => value)),
  server_time: readString,
});

/** The trees by server id; any tree that is not one rejects the whole map. */
const readTrees: Read<Record<string, BootstrapChannelTree>> = (value) => {
  if (!isRecord(value)) return undefined;
  const trees: Record<string, BootstrapChannelTree> = {};
  for (const [serverId, tree] of Object.entries(value)) {
    if (serverId === "__proto__") return undefined;
    const read = readTree(tree);
    if (read === undefined) return undefined;
    trees[serverId] = read;
  }
  return trees;
};

const readPayload = readObject<BootstrapPayload>({
  me: required(readEntity<BootstrapPayload["me"]>()),
  servers: required(readEvery(readEntity<Server>())),
  readStates: required(readReadStates),
  dms: required(readEvery(readRecordAs<BootstrapPayload["dms"][number]>())),
  friends: required(readEvery(readRecordAs<Relationship>())),
  notifySettings: required(readNotifySettings),
  channelsByServer: required(readTrees),
  active: readActive,
});

/**
 * The bootstrap body, or `undefined` when it is not one. An `active` part
 * that is there but malformed rejects the body too, rather than being
 * dropped: a body that is wrong in one part is not trusted in the others.
 */
export function readBootstrapPayload(
  value: unknown,
): BootstrapPayload | undefined {
  if (isRecord(value) && value.active !== undefined) {
    if (readActive(value.active) === undefined) return undefined;
  }
  return readPayload(value);
}
