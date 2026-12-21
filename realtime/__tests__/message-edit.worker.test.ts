// Who may change a message, against miniflare's D1, the real chat gateway and
// the real route handlers: only its author edits it, while Manage Messages
// still deletes and pins anyone's.

import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import schema from "../../d1_schema.sql?raw";
import { DEFAULT_KOVA_AUTH_URL } from "../../src/lib/site-defaults";
import { PERMISSIONS } from "../../src/lib/permissions";
import {
  issueSocketTicket,
  verifySocketTicket,
} from "../../src/lib/voice/socket-ticket";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
} from "../realtime-admission";
import { setTestRequestHeaders } from "../test-shims/react-start-server";

type RouteModule = { Route: { options: unknown } };
const loadRoute = (path: string) =>
  import(/* @vite-ignore */ path) as Promise<RouteModule>;

const MessagesRoute = (
  await loadRoute("../../src/routes/api/channels/$id/messages")
).Route;
const PinsRoute = (await loadRoute("../../src/routes/api/channels/$id/pins"))
  .Route;

const db = env.DB as unknown as D1Database;

/** Bearer token -> user id. */
const sessions = new Map<string, string>();
const realFetch = globalThis.fetch;

function fakeKova() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.startsWith(`${DEFAULT_KOVA_AUTH_URL}/api/auth/get-session`)) {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const token = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      const id = sessions.get(token);
      return id
        ? Response.json({
            user: { id, username: id, name: id },
            session: { id: `session-${id}` },
          })
        : Response.json({ error: "unauthorized" }, { status: 401 });
    }
    return realFetch(input as RequestInfo, init);
  });
}

async function run(sql: string, ...binds: unknown[]) {
  await db
    .prepare(sql)
    .bind(...binds)
    .run();
}

interface TestUser {
  id: string;
  username: string;
  token: string;
}

async function newUser(name: string): Promise<TestUser> {
  const tag = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  const id = `${name}-${tag}`;
  const username = `${name}${tag}`;
  await run(
    `INSERT INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, ?)`,
    id,
    username,
    name,
    new Date().toISOString(),
  );
  const token = `token-${id}`;
  sessions.set(token, id);
  return { id, username, token };
}

async function addRole(
  serverId: string,
  permissions: number,
  members: TestUser[],
  isDefault = 0,
) {
  const roleId = `role-${crypto.randomUUID()}`;
  await run(
    `INSERT INTO roles (id, server_id, name, permissions, is_default)
     VALUES (?, ?, ?, ?, ?)`,
    roleId,
    serverId,
    roleId,
    permissions,
    isDefault,
  );
  for (const member of members) {
    await run(
      `INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)`,
      serverId,
      member.id,
      roleId,
    );
  }
}

/** A server text channel with an author, a moderator and an administrator. */
async function newServer() {
  const [author, moderator, admin] = await Promise.all([
    newUser("author"),
    newUser("moderator"),
    newUser("admin"),
  ]);
  const serverId = `srv-${crypto.randomUUID()}`;
  const channelId = `ch-${crypto.randomUUID()}`;
  await run(
    `INSERT INTO servers (id, name, owner_id) VALUES (?, 'Server', ?)`,
    serverId,
    author.id,
  );
  for (const member of [author, moderator, admin]) {
    await run(
      `INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`,
      serverId,
      member.id,
    );
  }
  await run(
    `INSERT INTO channels (id, server_id, name, channel_type, position)
     VALUES (?, ?, 'general', 'text', 0)`,
    channelId,
    serverId,
  );
  await addRole(
    serverId,
    PERMISSIONS.VIEW_CHANNELS | PERMISSIONS.SEND_MESSAGES,
    [author, moderator, admin],
    1,
  );
  await addRole(serverId, PERMISSIONS.MANAGE_MESSAGES, [moderator]);
  await addRole(serverId, PERMISSIONS.ADMINISTRATOR, [admin]);
  return { channelId, author, moderator, admin };
}

async function newDm() {
  const author = await newUser("author");
  const other = await newUser("other");
  const channelId = `dm-${crypto.randomUUID()}`;
  await run(
    `INSERT INTO channels (id, server_id, name, channel_type, position)
     VALUES (?, NULL, ?, 'dm', 0)`,
    channelId,
    channelId,
  );
  for (const member of [author, other]) {
    await run(
      `INSERT INTO dm_recipients (channel_id, user_id) VALUES (?, ?)`,
      channelId,
      member.id,
    );
  }
  return { channelId, author, other };
}

async function insertMessage(channelId: string, author: TestUser) {
  const id = crypto.randomUUID();
  await run(
    `INSERT INTO messages (id, channel_id, author_id, content, created_at, content_revision)
     VALUES (?, ?, ?, 'hello', ?, 1)`,
    id,
    channelId,
    author.id,
    new Date().toISOString(),
  );
  return id;
}

function storedMessage(messageId: string) {
  return db
    .prepare(
      `SELECT content, is_pinned, content_revision FROM messages WHERE id = ?`,
    )
    .bind(messageId)
    .first<{
      content: string;
      is_pinned: number;
      content_revision: number;
    }>();
}

interface Frame {
  op: number;
  d: { event?: string; data?: Record<string, unknown>; code?: number };
}

/** A gateway socket subscribed to `channelId`, keeping every frame it gets. */
async function openGateway(
  user: TestUser,
  channelId: string,
  roomName: string,
) {
  const ticket = await issueSocketTicket(
    {
      accessMode: "authenticated",
      audience: "global",
      expiresAt: Date.now() + 60_000,
      nonce: crypto.randomUUID(),
      roomSlug: "global-gateway",
      subject: user.id,
    },
    env.CALLS_APP_SECRET,
  );
  const verification = await verifySocketTicket(ticket, env.CALLS_APP_SECRET, {
    accessMode: "authenticated",
    audience: "global",
    now: Date.now(),
    roomSlug: "global-gateway",
  });
  if (!verification.ok) throw new Error("Expected test ticket to verify");
  const headers = appendRealtimeAdmissionHeaders(
    new Headers({
      Upgrade: "websocket",
      "Sec-WebSocket-Protocol": "ralph.realtime.v1",
    }),
    await createRealtimeAdmissionContext(verification.claims),
  );
  const room = env.MEETING_ROOM.get(env.MEETING_ROOM.idFromName(roomName));
  const response = await room.fetch("https://internal/api/gateway?v=1", {
    headers,
  });
  const socket = response.webSocket;
  if (!socket) throw new Error("Expected WebSocket upgrade response");

  const frames: Frame[] = [];
  socket.addEventListener("message", (message: MessageEvent<string>) => {
    frames.push(JSON.parse(message.data) as Frame);
  });
  socket.accept();

  /** Takes the first unread frame `wanted` matches. */
  const next = async (wanted: (frame: Frame) => boolean) => {
    let found = -1;
    await vi.waitFor(
      () => {
        found = frames.findIndex(wanted);
        expect(found).toBeGreaterThanOrEqual(0);
      },
      { timeout: 4000, interval: 10 },
    );
    return frames.splice(found, 1)[0]!;
  };
  const send = (op: number, d: unknown) =>
    socket.send(JSON.stringify({ op, d }));

  await next((frame) => frame.op === 8);
  send(0, { name: user.username });
  await next((frame) => frame.op === 2);
  send(27, { channel_id: channelId });
  await next((frame) => frame.d?.event === "PRESENCE_LIST");

  return { send, next, close: () => socket.close() };
}

const isError = (frame: Frame) => frame.op === 18;
const isDispatch = (event: string) => (frame: Frame) =>
  frame.op === 19 && frame.d.event === event;

async function call(
  route: { options: unknown },
  method: string,
  user: TestUser,
  channelId: string,
  path: string,
  body: unknown,
) {
  const headers = new Headers({
    authorization: `Bearer ${user.token}`,
    "content-type": "application/json",
  });
  setTestRequestHeaders(headers);
  const handlers = (
    route.options as {
      server: {
        handlers: Record<
          string,
          (args: {
            request: Request;
            params: Record<string, string>;
          }) => Promise<Response>
        >;
      };
    }
  ).server.handlers;
  return handlers[method]!({
    request: new Request(`https://yap.test/api/channels/${channelId}/${path}`, {
      method,
      headers,
      body: JSON.stringify(body),
    }),
    params: { id: channelId },
  });
}

beforeAll(async () => {
  const statements = schema
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
  for (const statement of statements) {
    await db.prepare(statement).run();
  }
});

beforeEach(() => {
  fakeKova();
});

afterEach(() => {
  vi.restoreAllMocks();
  setTestRequestHeaders(null);
});

describe("editing over the gateway (op 21)", () => {
  it.each(["moderator", "admin"] as const)(
    "refuses a %s editing someone else's message",
    async (who) => {
      const server = await newServer();
      const { channelId, author } = server;
      const messageId = await insertMessage(channelId, author);
      const room = `edit-${channelId}`;
      const watching = await openGateway(author, channelId, room);
      const other = await openGateway(server[who], channelId, room);

      other.send(21, { message_id: messageId, content: "rewritten" });
      const reply = await other.next(
        (frame) => isError(frame) || isDispatch("MESSAGE_UPDATE")(frame),
      );
      expect(reply).toMatchObject({
        op: 18,
        d: { code: 4004, message: "Message not found or not owner" },
      });
      expect(await storedMessage(messageId)).toMatchObject({
        content: "hello",
        content_revision: 1,
      });

      // The author's own edit is the first update anyone sees.
      watching.send(21, { message_id: messageId, content: "mine" });
      expect(
        (await watching.next(isDispatch("MESSAGE_UPDATE"))).d.data,
      ).toMatchObject({ content: "mine", content_revision: 2 });

      watching.close();
      other.close();
    },
  );

  it.each([
    ["server channel", newServer],
    ["DM", newDm],
  ])("lets the author edit their own message in a %s", async (_, make) => {
    const { channelId, author } = await make();
    const messageId = await insertMessage(channelId, author);
    const socket = await openGateway(author, channelId, `edit-${channelId}`);

    socket.send(21, { message_id: messageId, content: "edited" });
    expect(
      (await socket.next(isDispatch("MESSAGE_UPDATE"))).d.data,
    ).toMatchObject({ id: messageId, content: "edited" });
    expect(await storedMessage(messageId)).toMatchObject({
      content: "edited",
      content_revision: 2,
    });
    socket.close();
  });
});

describe("Manage Messages on someone else's message", () => {
  it("still deletes it over the gateway (op 22)", async () => {
    const { channelId, author, moderator } = await newServer();
    const messageId = await insertMessage(channelId, author);
    const socket = await openGateway(moderator, channelId, `edit-${channelId}`);

    socket.send(22, { message_id: messageId, channel_id: channelId });
    expect(
      (await socket.next(isDispatch("MESSAGE_DELETE"))).d.data,
    ).toMatchObject({ id: messageId });
    expect(await storedMessage(messageId)).toBeNull();
    socket.close();
  });

  it("still deletes it over REST", async () => {
    const { channelId, author, moderator } = await newServer();
    const messageId = await insertMessage(channelId, author);

    const response = await call(
      MessagesRoute,
      "DELETE",
      moderator,
      channelId,
      "messages",
      { message_id: messageId },
    );
    expect(response.status).toBe(200);
    expect(await storedMessage(messageId)).toBeNull();
  });

  it("still pins it", async () => {
    const { channelId, author, moderator } = await newServer();
    const messageId = await insertMessage(channelId, author);

    const response = await call(
      PinsRoute,
      "PUT",
      moderator,
      channelId,
      "pins",
      { message_id: messageId, pinned: true },
    );
    expect(response.status).toBe(200);
    expect((await storedMessage(messageId))?.is_pinned).toBe(1);
  });
});
