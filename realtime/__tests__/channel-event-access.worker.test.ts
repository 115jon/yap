import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";

import schema from "../../d1_schema.sql?raw";
import { GatewayOp } from "../../src/lib/gateway-protocol";
import {
  issueSocketTicket,
  verifySocketTicket,
} from "../../src/lib/voice/socket-ticket";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
} from "../realtime-admission";

// Who hears a channel event on the global gateway. An event that carries the
// channel itself goes only to members who may see that channel, live and on
// resume; a delete and an id-only update go to the whole server, so a member
// who just lost the channel still refreshes.

type Frame = { op: number; d: any };

interface Client {
  userId: string;
  socket: WebSocket;
  frames: Frame[];
  sessionId: string;
}

const db = env.DB as unknown as D1Database;
const VIEW_CHANNELS = 1 << 8;

async function run(sql: string, ...binds: unknown[]) {
  await db
    .prepare(sql)
    .bind(...binds)
    .run();
}

beforeAll(async () => {
  const statements = schema
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
  for (const statement of statements) await db.prepare(statement).run();
  for (const id of ["owner"]) {
    await run(
      `INSERT OR IGNORE INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, ?)`,
      id,
      id,
      id,
      new Date().toISOString(),
    );
  }
});

/** A server with a visible channel and one @everyone may not see. */
async function newServer() {
  const id = `server-${crypto.randomUUID()}`;
  const everyoneId = `role-${crypto.randomUUID()}`;
  const visibleId = `text-${crypto.randomUUID()}`;
  const hiddenId = `text-${crypto.randomUUID()}`;
  const gatewayName = crypto.randomUUID();
  await run(
    `INSERT INTO servers (id, name, owner_id) VALUES (?, 'Events', 'owner')`,
    id,
  );
  await run(
    `INSERT INTO roles (id, server_id, name, permissions, is_default) VALUES (?, ?, '@everyone', ?, 1)`,
    everyoneId,
    id,
    VIEW_CHANNELS,
  );
  for (const channelId of [visibleId, hiddenId]) {
    await run(
      `INSERT INTO channels (id, server_id, name, channel_type) VALUES (?, ?, 'general', 'text')`,
      channelId,
      id,
    );
  }
  await run(
    `INSERT INTO channel_permission_overrides (id, channel_id, target_id, target_type, allow, deny)
     VALUES (?, ?, ?, 'role', 0, ?)`,
    crypto.randomUUID(),
    hiddenId,
    everyoneId,
    VIEW_CHANNELS,
  );
  return { id, everyoneId, visibleId, hiddenId, gatewayName };
}

type Server = Awaited<ReturnType<typeof newServer>>;

function gateway(server: Server) {
  return env.MEETING_ROOM.get(env.MEETING_ROOM.idFromName(server.gatewayName));
}

/** Adds a member; an insider also gets into the hidden channel. */
async function newMember(server: Server, { insider = false } = {}) {
  const userId = `user-${crypto.randomUUID()}`;
  await run(
    `INSERT INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, ?)`,
    userId,
    userId,
    userId,
    new Date().toISOString(),
  );
  await run(
    `INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`,
    server.id,
    userId,
  );
  await run(
    `INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)`,
    server.id,
    userId,
    server.everyoneId,
  );
  if (insider) {
    await run(
      `INSERT INTO channel_permission_overrides (id, channel_id, target_id, target_type, allow, deny)
       VALUES (?, ?, ?, 'user', ?, 0)`,
      crypto.randomUUID(),
      server.hiddenId,
      userId,
      VIEW_CHANNELS,
    );
  }
  return userId;
}

async function removeFromHidden(server: Server, userId: string) {
  await run(
    `DELETE FROM channel_permission_overrides WHERE channel_id = ? AND target_id = ?`,
    server.hiddenId,
    userId,
  );
}

async function open(server: Server, userId: string): Promise<Client> {
  const claims = {
    accessMode: "authenticated" as const,
    audience: "global" as const,
    expiresAt: Date.now() + 60_000,
    nonce: crypto.randomUUID(),
    roomSlug: "global-gateway",
    subject: userId,
  };
  const ticket = await issueSocketTicket(claims, env.CALLS_APP_SECRET);
  const verification = await verifySocketTicket(ticket, env.CALLS_APP_SECRET, {
    accessMode: "authenticated",
    audience: "global",
    now: Date.now(),
    roomSlug: "global-gateway",
  });
  if (!verification.ok) throw new Error("Expected test ticket to verify");
  const response = await gateway(server).fetch(
    "https://internal/api/gateway?v=1",
    {
      headers: appendRealtimeAdmissionHeaders(
        new Headers({
          Upgrade: "websocket",
          "Sec-WebSocket-Protocol": "ralph.realtime.v1",
        }),
        await createRealtimeAdmissionContext(verification.claims),
      ),
    },
  );
  const socket = response.webSocket;
  if (!socket) throw new Error(`no socket (${response.status})`);
  const frames: Frame[] = [];
  socket.addEventListener("message", (event) => {
    frames.push(JSON.parse(event.data as string) as Frame);
  });
  socket.accept();
  const client = { userId, socket, frames, sessionId: "" };
  await frame(client, (f) => f.op === GatewayOp.Hello);
  return client;
}

async function frame(
  client: Client,
  predicate: (frame: Frame) => boolean,
): Promise<Frame> {
  return vi.waitFor(
    () => {
      const found = client.frames.find(predicate);
      if (!found) throw new Error("frame not received");
      return found;
    },
    { timeout: 4_000, interval: 5 },
  );
}

async function connect(server: Server, userId: string): Promise<Client> {
  const client = await open(server, userId);
  client.socket.send(
    JSON.stringify({ op: GatewayOp.Identify, d: { name: userId } }),
  );
  const ready = await frame(client, (f) => f.op === GatewayOp.Ready);
  client.sessionId = ready.d.participant_id;
  client.socket.send(
    JSON.stringify({
      op: GatewayOp.ServerSubscribe,
      d: { server_id: server.id },
    }),
  );
  // No reply frame: wait for the room to record it.
  await vi.waitFor(
    async () => {
      const subscribed = await runInDurableObject(gateway(server), (instance) =>
        [
          ...(
            instance as unknown as {
              sessions: Map<
                WebSocket,
                { id: string; subscribed_servers: string[] }
              >;
            }
          ).sessions.values(),
        ].some(
          (session) =>
            session.id === client.sessionId &&
            session.subscribed_servers.includes(server.id),
        ),
      );
      expect(subscribed).toBe(true);
    },
    { timeout: 4_000, interval: 5 },
  );
  return client;
}

/** Drops the socket and waits until the gateway holds the session. */
async function disconnect(server: Server, client: Client) {
  client.socket.close();
  await vi.waitFor(
    async () => {
      const held = await runInDurableObject(gateway(server), (instance) =>
        (
          instance as unknown as { resumableSessions: Map<string, unknown> }
        ).resumableSessions.has(client.sessionId),
      );
      expect(held).toBe(true);
    },
    { timeout: 4_000, interval: 5 },
  );
}

async function resume(server: Server, client: Client): Promise<Client> {
  const resumed = await open(server, client.userId);
  resumed.socket.send(
    JSON.stringify({
      op: GatewayOp.Resume,
      d: { session_id: client.sessionId, seq_ack: 0 },
    }),
  );
  await frame(resumed, (f) => f.op === GatewayOp.Resumed);
  return resumed;
}

async function broadcast(server: Server, event: string, data: unknown) {
  const response = await gateway(server).fetch("https://internal/broadcast", {
    method: "POST",
    body: JSON.stringify({ server_id: server.id, event, data }),
  });
  expect(response.status).toBe(200);
}

/**
 * The channel events a client has, once everything sent before now has
 * arrived: a marker sent to the whole server comes after all of them.
 */
async function received(server: Server, client: Client) {
  const marker = crypto.randomUUID();
  await broadcast(server, "TEST_MARKER", { server_id: server.id, marker });
  await frame(client, (f) => f.d?.data?.marker === marker);
  return client.frames
    .filter(
      (f) =>
        f.op === GatewayOp.Dispatch &&
        (f.d.event === "CHANNEL_UPDATE" || f.d.event === "CHANNEL_DELETE"),
    )
    .map((f) => ({ event: f.d.event as string, data: f.d.data }));
}

function edited(server: Server, channelId: string, name: string) {
  return {
    server_id: server.id,
    channel: { id: channelId, server_id: server.id, name },
  };
}

describe("a channel event that carries the channel", () => {
  it("reaches only members who may see the channel", async () => {
    const server = await newServer();
    const insider = await connect(
      server,
      await newMember(server, { insider: true }),
    );
    const outsider = await connect(server, await newMember(server));

    const hidden = edited(server, server.hiddenId, "staff");
    const visible = edited(server, server.visibleId, "lobby");
    await broadcast(server, "CHANNEL_UPDATE", hidden);
    await broadcast(server, "CHANNEL_UPDATE", visible);

    expect(await received(server, outsider)).toEqual([
      { event: "CHANNEL_UPDATE", data: visible },
    ]);
    expect(await received(server, insider)).toEqual([
      { event: "CHANNEL_UPDATE", data: hidden },
      { event: "CHANNEL_UPDATE", data: visible },
    ]);
  });

  it("is not sent on a cached answer after access is removed", async () => {
    const server = await newServer();
    const insider = await connect(
      server,
      await newMember(server, { insider: true }),
    );
    const before = edited(server, server.hiddenId, "before");
    await broadcast(server, "CHANNEL_UPDATE", before);

    await removeFromHidden(server, insider.userId);
    // No separate override event: the edit itself must drop the old answer.
    await broadcast(
      server,
      "CHANNEL_UPDATE",
      edited(server, server.hiddenId, "after"),
    );

    expect(await received(server, insider)).toEqual([
      { event: "CHANNEL_UPDATE", data: before },
    ]);
  });

  it("is replayed only to members who may still see the channel", async () => {
    const server = await newServer();
    const insider = await connect(
      server,
      await newMember(server, { insider: true }),
    );
    const removed = await connect(
      server,
      await newMember(server, { insider: true }),
    );
    const outsider = await connect(server, await newMember(server));
    await disconnect(server, insider);
    await disconnect(server, removed);
    await disconnect(server, outsider);

    const hidden = edited(server, server.hiddenId, "staff");
    await broadcast(server, "CHANNEL_UPDATE", hidden);
    await removeFromHidden(server, removed.userId);

    const event = { event: "CHANNEL_UPDATE", data: hidden };
    expect(await received(server, await resume(server, outsider))).toEqual([]);
    expect(await received(server, await resume(server, removed))).toEqual([]);
    expect(await received(server, await resume(server, insider))).toEqual([
      event,
    ]);
  });
});

describe("events that stay server wide", () => {
  it("delivers a delete of a hidden and of a visible channel, live and on resume", async () => {
    const server = await newServer();
    const insiderId = await newMember(server, { insider: true });
    const outsiderId = await newMember(server);
    const live = await connect(server, insiderId);
    const away = await connect(server, insiderId);
    const awayOutsider = await connect(server, outsiderId);
    await disconnect(server, away);
    await disconnect(server, awayOutsider);

    const deletes = [server.hiddenId, server.visibleId].map((id) => ({
      id,
      server_id: server.id,
    }));
    for (const data of deletes) {
      // The row (and its overrides) is gone before the event is sent.
      await run(
        `DELETE FROM channel_permission_overrides WHERE channel_id = ?`,
        data.id,
      );
      await run(`DELETE FROM channels WHERE id = ?`, data.id);
      await broadcast(server, "CHANNEL_DELETE", data);
    }

    const events = deletes.map((data) => ({ event: "CHANNEL_DELETE", data }));
    expect(await received(server, live)).toEqual(events);
    expect(await received(server, await resume(server, away))).toEqual(events);
    expect(await received(server, await resume(server, awayOutsider))).toEqual(
      events,
    );
  });

  it("delivers an id-only update to a member who just lost the channel", async () => {
    const server = await newServer();
    const insiderId = await newMember(server, { insider: true });
    const live = await connect(server, insiderId);
    const away = await connect(server, insiderId);
    await disconnect(server, away);

    await removeFromHidden(server, insiderId);
    const data = { server_id: server.id, id: server.hiddenId };
    await broadcast(server, "CHANNEL_UPDATE", data);

    const events = [{ event: "CHANNEL_UPDATE", data }];
    expect(await received(server, live)).toEqual(events);
    expect(await received(server, await resume(server, away))).toEqual(events);
  });
});
