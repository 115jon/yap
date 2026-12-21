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
import { setTestRequestHeaders } from "../test-shims/react-start-server";

// ATTACH_FILES is a channel permission: the single upload, the GIF post and
// the chunked upload follow the channel's overrides, not only the server-wide
// roles. Real route handlers against miniflare's D1 and R2; Kova is faked at
// its get-session call.

type RouteModule = { Route: { options: unknown } };
const loadRoute = (path: string) =>
  import(/* @vite-ignore */ path) as Promise<RouteModule>;

type Handler = (args: {
  request: Request;
  params: Record<string, string>;
}) => Promise<Response>;

async function handler(path: string, method: string): Promise<Handler> {
  const { Route } = await loadRoute(path);
  const fn = (
    Route.options as { server: { handlers: Record<string, Handler> } }
  ).server.handlers[method];
  if (!fn) throw new Error(`no ${method} handler`);
  return fn;
}

const base = "../../src/routes/api/channels/$id";
const upload = await handler(`${base}/messages/upload`, "POST");
const gif = await handler(`${base}/messages/gif`, "POST");
const create = await handler(`${base}/uploads`, "POST");
const part = await handler(
  `${base}/uploads/$uploadId/parts/$partNumber`,
  "PUT",
);
const complete = await handler(`${base}/uploads/$uploadId/complete`, "POST");

const db = env.DB as unknown as D1Database;
const BASE = "https://yap.test";
const MEMBER = PERMISSIONS.VIEW_CHANNELS | PERMISSIONS.SEND_MESSAGES;
const realFetch = globalThis.fetch;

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
  for (const id of ["owner", "someone-else"]) {
    await run(
      `INSERT OR IGNORE INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, ?)`,
      id,
      id,
      id,
      new Date().toISOString(),
    );
  }
});

beforeEach(() => {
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
      // The token is the user id.
      const id = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      return Response.json({
        user: { id, username: id, name: id },
        session: { id: `session-${id}` },
      });
    }
    return realFetch(input as RequestInfo, init);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  setTestRequestHeaders(null);
});

async function override(
  channelId: string,
  targetId: string,
  targetType: "role" | "user",
  allow: number,
  deny: number,
) {
  await run(
    `INSERT INTO channel_permission_overrides (id, channel_id, target_id, target_type, allow, deny)
     VALUES (?, ?, ?, ?, ?, ?)`,
    crypto.randomUUID(),
    channelId,
    targetId,
    targetType,
    allow,
    deny,
  );
}

/** A signed-in member of a new server whose @everyone has `permissions`. */
async function member(permissions: number) {
  const userId = `user-${crypto.randomUUID()}`;
  const serverId = `server-${crypto.randomUUID()}`;
  const everyoneId = `role-${crypto.randomUUID()}`;
  const channelId = `text-${crypto.randomUUID()}`;
  await run(
    `INSERT INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, ?)`,
    userId,
    userId,
    userId,
    new Date().toISOString(),
  );
  await run(
    `INSERT INTO servers (id, name, owner_id) VALUES (?, 'Files', 'owner')`,
    serverId,
  );
  await run(
    `INSERT INTO roles (id, server_id, name, permissions, is_default) VALUES (?, ?, '@everyone', ?, 1)`,
    everyoneId,
    serverId,
    permissions,
  );
  await run(
    `INSERT INTO channels (id, server_id, name, channel_type) VALUES (?, ?, 'general', 'text')`,
    channelId,
    serverId,
  );
  await run(
    `INSERT INTO server_members (server_id, user_id) VALUES (?, ?)`,
    serverId,
    userId,
  );
  await run(
    `INSERT INTO member_roles (server_id, user_id, role_id) VALUES (?, ?, ?)`,
    serverId,
    userId,
    everyoneId,
  );
  setTestRequestHeaders({ authorization: `Bearer ${userId}` });
  return { userId, serverId, everyoneId, channelId };
}

type Member = Awaited<ReturnType<typeof member>>;

/** Server-wide the member may attach; this channel says no. */
async function deniedHere() {
  const m = await member(MEMBER | PERMISSIONS.ATTACH_FILES);
  await override(
    m.channelId,
    m.everyoneId,
    "role",
    0,
    PERMISSIONS.ATTACH_FILES,
  );
  return m;
}

/** Server-wide the member may not attach; this channel lets them. */
async function allowedHere() {
  const m = await member(MEMBER);
  await override(m.channelId, m.userId, "user", PERMISSIONS.ATTACH_FILES, 0);
  return m;
}

function request(
  m: Member,
  path: string,
  init: RequestInit & { headers?: Record<string, string> },
) {
  return new Request(`${BASE}/api/channels/${m.channelId}/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${m.userId}`, ...init.headers },
  });
}

function postFile(m: Member, messageId?: string) {
  const body = new FormData();
  body.set("file", new File(["notes"], "notes.txt", { type: "text/plain" }));
  if (messageId) body.set("message_id", messageId);
  return upload({
    request: request(m, "messages/upload", { method: "POST", body }),
    params: { id: m.channelId },
  });
}

function postGif(m: Member) {
  return gif({
    request: request(m, "messages/gif", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "tenor",
        source_url: "https://media.tenor.com/a/party.gif",
      }),
    }),
    params: { id: m.channelId },
  });
}

function startChunked(m: Member) {
  return create({
    request: request(m, "uploads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filename: "a.bin", size: 4 }),
    }),
    params: { id: m.channelId },
  });
}

async function sendOnlyPart(m: Member, uploadId: string) {
  const response = await part({
    request: request(m, `uploads/${uploadId}/parts/1`, {
      method: "PUT",
      headers: { "content-length": "4" },
      body: new Uint8Array([1, 2, 3, 4]),
    }),
    params: { id: m.channelId, uploadId, partNumber: "1" },
  });
  expect(response.status).toBe(200);
}

function finishChunked(m: Member, uploadId: string) {
  return complete({
    request: request(m, `uploads/${uploadId}/complete`, { method: "POST" }),
    params: { id: m.channelId, uploadId },
  });
}

describe("a channel that denies ATTACH_FILES", () => {
  it("refuses a file upload", async () => {
    expect((await postFile(await deniedHere())).status).toBe(403);
  });

  it("refuses a GIF", async () => {
    expect((await postGif(await deniedHere())).status).toBe(403);
  });

  it("refuses to start a chunked upload", async () => {
    expect((await startChunked(await deniedHere())).status).toBe(403);
  });

  it("refuses to finish a chunked upload started before the deny", async () => {
    const m = await member(MEMBER | PERMISSIONS.ATTACH_FILES);
    const started = await startChunked(m);
    expect(started.status).toBe(201);
    const { upload_id } = (await started.json()) as { upload_id: string };
    await sendOnlyPart(m, upload_id);
    await override(
      m.channelId,
      m.everyoneId,
      "role",
      0,
      PERMISSIONS.ATTACH_FILES,
    );

    expect((await finishChunked(m, upload_id)).status).toBe(403);
  });
});

describe("a channel that allows ATTACH_FILES", () => {
  it("accepts a file upload", async () => {
    expect((await postFile(await allowedHere())).status).toBe(201);
  });

  it("accepts a GIF", async () => {
    expect((await postGif(await allowedHere())).status).toBe(201);
  });

  it("accepts a chunked upload from start to finish", async () => {
    const m = await allowedHere();
    const started = await startChunked(m);
    expect(started.status).toBe(201);
    const { upload_id } = (await started.json()) as { upload_id: string };
    await sendOnlyPart(m, upload_id);

    expect((await finishChunked(m, upload_id)).status).toBe(201);
  });
});

describe("attaching to someone else's message", () => {
  async function othersMessage(m: Member) {
    const id = crypto.randomUUID();
    await run(
      `INSERT INTO messages (id, channel_id, author_id, content, created_at) VALUES (?, ?, 'someone-else', 'hi', ?)`,
      id,
      m.channelId,
      new Date().toISOString(),
    );
    return id;
  }

  it("still needs the server-wide MANAGE_MESSAGES", async () => {
    const m = await member(MEMBER | PERMISSIONS.ATTACH_FILES);
    await override(
      m.channelId,
      m.userId,
      "user",
      PERMISSIONS.MANAGE_MESSAGES,
      0,
    );
    const response = await postFile(m, await othersMessage(m));
    expect(response.status).toBe(403);

    const moderator = await member(
      MEMBER | PERMISSIONS.ATTACH_FILES | PERMISSIONS.MANAGE_MESSAGES,
    );
    const moderated = await postFile(moderator, await othersMessage(moderator));
    expect(moderated.status).toBe(201);
  });
});
