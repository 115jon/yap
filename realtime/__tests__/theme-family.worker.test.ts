// The synced theme against miniflare's D1, the real route handlers and the
// real chat gateway: a family and a mode are stored beside the old
// preference only when all three name the same look, a write that carries the
// preference alone clears them, and only the user's own sessions hear about
// it. Kova is faked at its get-session call; nothing else is stubbed.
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
import {
  issueSocketTicket,
  verifySocketTicket,
} from "../../src/lib/voice/socket-ticket";
import { DEFAULT_KOVA_AUTH_URL } from "../../src/lib/site-defaults";
import {
  appendRealtimeAdmissionHeaders,
  createRealtimeAdmissionContext,
} from "../realtime-admission";
import { setTestRequestHeaders } from "../test-shims/react-start-server";
import { deliverAccountWebhook } from "./account-webhook";

type RouteModule = { Route: { options: unknown } };
const loadRoute = (path: string) =>
  import(/* @vite-ignore */ path) as Promise<RouteModule>;

const ProfileRoute = (await loadRoute("../../src/routes/api/update-profile"))
  .Route;
const MeRoute = (await loadRoute("../../src/routes/api/users/me")).Route;
const UserProfileRoute = (
  await loadRoute("../../src/routes/api/users/$id/profile")
).Route;

type Handler = (args: {
  request: Request;
  params?: Record<string, string>;
}) => Promise<Response>;

function handler(route: { options: unknown }, method: string): Handler {
  const fn = (
    route.options as { server: { handlers: Record<string, Handler> } }
  ).server.handlers[method];
  if (!fn) throw new Error(`no ${method} handler`);
  return fn;
}

const db = env.DB as unknown as D1Database;
const BASE = "https://yap.test";
const THEME_FIELDS = [
  "theme_preference",
  "theme_sync_enabled",
  "theme_family",
  "theme_mode",
];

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
  token: string;
}

async function newUser(name: string): Promise<TestUser> {
  const id = `${name}-${crypto.randomUUID()}`;
  await run(
    `INSERT INTO users (id, username, created_at) VALUES (?, ?, ?)`,
    id,
    id.replaceAll("-", "").slice(0, 30),
    new Date().toISOString(),
  );
  const token = `token-${id}`;
  sessions.set(token, id);
  return { id, token };
}

/** Calls a route handler as `user`. */
async function call(
  route: { options: unknown },
  method: string,
  user: TestUser,
  path: string,
  body?: unknown,
  params?: Record<string, string>,
) {
  const headers = new Headers({ authorization: `Bearer ${user.token}` });
  // Routes that read the current request's headers (requireAuth()).
  setTestRequestHeaders(headers);
  if (body !== undefined) headers.set("content-type", "application/json");
  const response = await handler(
    route,
    method,
  )({
    request: new Request(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params,
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

const save = (user: TestUser, body: Record<string, unknown>) =>
  call(ProfileRoute, "PATCH", user, "/api/update-profile", body);

const theme = (row: Record<string, unknown> | null) =>
  THEME_FIELDS.map((field) => row?.[field]);

/** [preference, sync, family, mode] as stored. */
const stored = async (user: TestUser) =>
  theme(
    await db
      .prepare(`SELECT ${THEME_FIELDS.join(", ")} FROM users WHERE id = ?`)
      .bind(user.id)
      .first(),
  );

const MIKU = {
  themePreference: "miku-dark",
  themeSyncEnabled: true,
  themeFamily: "miku",
  themeMode: "system",
};

/** An account that already has a family and a mode. */
async function mikuUser(): Promise<TestUser> {
  const user = await newUser("miku");
  expect((await save(user, MIKU)).status).toBe(200);
  expect(await stored(user)).toEqual(["miku-dark", 1, "miku", "system"]);
  return user;
}

type Frame = { op: number; d: { event?: string; data?: unknown } };

/** A signed-in socket on the live gateway, and every frame it was sent. */
async function openGateway(user: TestUser, serverId?: string) {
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
  const room = env.MEETING_ROOM.get(
    env.MEETING_ROOM.idFromName("global-gateway"),
  );
  const response = await room.fetch("https://internal/api/gateway?v=1", {
    headers,
  });
  const socket = response.webSocket;
  if (!socket) throw new Error(`no socket (${response.status})`);
  const frames: Frame[] = [];
  socket.addEventListener("message", (event) => {
    frames.push(JSON.parse(event.data as string) as Frame);
  });
  socket.accept();
  const seen = (op: number) =>
    vi.waitFor(() => expect(frames.some((f) => f.op === op)).toBe(true), {
      timeout: 4_000,
      interval: 5,
    });
  await seen(8);
  socket.send(JSON.stringify({ op: 0, d: { name: user.id } }));
  await seen(2);
  if (serverId)
    socket.send(JSON.stringify({ op: 35, d: { server_id: serverId } }));
  const profileUpdates = () =>
    frames.flatMap((f) =>
      f.op === 19 && f.d.event === "USER_PROFILE_UPDATE"
        ? [f.d.data as Record<string, unknown>]
        : [],
    );
  return { socket, profileUpdates };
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

describe("saving a family and a mode", () => {
  it.each([
    ["light", "default", "light"],
    ["dark", "default", "dark"],
    ["system", "default", "system"],
    ["light", "sunhat", "light"],
    ["dark", "sunhat", "dark"],
    ["system", "sunhat", "system"],
    ["light", "charge", "light"],
    ["dark", "charge", "dark"],
    ["system", "charge", "system"],
    ["light", "ribbon", "light"],
    ["dark", "ribbon", "dark"],
    ["system", "ribbon", "system"],
    ["light", "wizard", "light"],
    ["dark", "wizard", "dark"],
    ["system", "wizard", "system"],
    ["miku-light", "miku", "light"],
    ["miku-dark", "miku", "dark"],
    ["miku-light", "miku", "system"],
    ["miku-dark", "miku", "system"],
    ["spiderman-light", "spiderman", "light"],
    ["spiderman-dark", "spiderman", "dark"],
    ["spiderman-light", "spiderman", "system"],
    ["spiderman-dark", "spiderman", "system"],
  ])("stores and returns %s with %s and %s", async (preference, f, mode) => {
    const user = await newUser("ada");
    const saved = await save(user, {
      themePreference: preference,
      themeSyncEnabled: true,
      themeFamily: f,
      themeMode: mode,
    });
    expect(saved.status).toBe(200);
    const answered = [preference, true, f, mode];
    expect(theme(saved.body.user as Record<string, unknown>)).toEqual(answered);
    expect(await stored(user)).toEqual([preference, 1, f, mode]);
    const me = await call(MeRoute, "GET", user, "/api/users/me");
    expect(theme(me.body)).toEqual([preference, 1, f, mode]);
  });

  it.each([
    ["a mode of another look", { ...MIKU, themeMode: "light" }],
    [
      "an old id under a theme that has none",
      { ...MIKU, themeFamily: "sunhat" },
    ],
    ["another family", { ...MIKU, themeFamily: "spiderman" }],
    ["system as the preference", { ...MIKU, themePreference: "system" }],
    ["an unknown family", { ...MIKU, themeFamily: "matcha" }],
    ["an unknown mode", { ...MIKU, themeMode: "dim" }],
    ["a family alone", { ...MIKU, themeMode: undefined }],
    ["a mode alone", { ...MIKU, themeFamily: null }],
    ["no preference", { ...MIKU, themePreference: undefined }],
    ["an empty preference", { ...MIKU, themePreference: null }],
  ])("refuses %s and changes nothing", async (_name, body) => {
    const user = await mikuUser();
    const refused = await save(user, { ...body, bio: "changed" });
    expect(refused.status).toBe(400);
    expect(await stored(user)).toEqual(["miku-dark", 1, "miku", "system"]);
  });

  it("clears both when a released client saves its preference alone", async () => {
    const user = await mikuUser();
    await save(user, { themePreference: "dark", themeSyncEnabled: true });
    expect(await stored(user)).toEqual(["dark", 1, null, null]);
    // Also where the preference reads the same with and without the theme.
    const sunhat = { ...MIKU, themePreference: "dark", themeMode: "dark" };
    await save(user, { ...sunhat, themeFamily: "sunhat" });
    expect(await stored(user)).toEqual(["dark", 1, "sunhat", "dark"]);
    await save(user, { themePreference: "dark" });
    expect(await stored(user)).toEqual(["dark", 1, null, null]);
  });

  it("clears both even when the preference stays the same", async () => {
    const user = await mikuUser();
    await save(user, { themePreference: "miku-dark" });
    expect(await stored(user)).toEqual(["miku-dark", 1, null, null]);
  });

  it.each([
    ["alone", { themeSyncEnabled: false }],
    ["with a theme", { ...MIKU, themeSyncEnabled: false }],
    [
      "with one that does not fit",
      { ...MIKU, themeSyncEnabled: false, themeMode: "light" },
    ],
    [
      "with an unknown one",
      { themeSyncEnabled: false, themePreference: "matcha" },
    ],
    ["as 0", { ...MIKU, themeSyncEnabled: 0 }],
    ["as null", { ...MIKU, themeSyncEnabled: null }],
  ])("clears all three when sync goes off, sent %s", async (_name, body) => {
    const user = await mikuUser();
    expect((await save(user, body)).status).toBe(200);
    expect(await stored(user)).toEqual([null, 0, null, null]);
  });

  it("leaves the theme alone when something else is saved", async () => {
    const user = await mikuUser();
    await save(user, { bio: "hi" });
    await save(user, { themeSyncEnabled: true });
    expect(await stored(user)).toEqual(["miku-dark", 1, "miku", "system"]);
  });
});

describe("who hears about a theme", () => {
  it("tells the user's other session all four, in no server too", async () => {
    const user = await newUser("ada");
    const other = await openGateway(user);
    await save(user, MIKU);
    // The profile itself comes in an event of its own, without a theme.
    await vi.waitFor(() =>
      expect(
        other
          .profileUpdates()
          .filter((update) => "theme_preference" in update)
          .map(theme),
      ).toEqual([["miku-dark", true, "miku", "system"]]),
    );
    await save(user, { themeSyncEnabled: false });
    await vi.waitFor(() =>
      expect(other.profileUpdates().map(theme).at(-1)).toEqual([
        null,
        false,
        null,
        null,
      ]),
    );
    other.socket.close();
  });

  it("keeps it from someone who shares a server, and out of an unrelated save", async () => {
    const user = await newUser("ada");
    const friend = await newUser("bob");
    const serverId = `server-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await run(
      `INSERT INTO servers (id, name, owner_id, created_at) VALUES (?, 'S', ?, ?)`,
      serverId,
      friend.id,
      now,
    );
    for (const member of [user, friend])
      await run(
        `INSERT INTO server_members (server_id, user_id, joined_at) VALUES (?, ?, ?)`,
        serverId,
        member.id,
        now,
      );
    const own = await openGateway(user, serverId);
    const others = await openGateway(friend, serverId);
    // The subscription has no answer: save until the friend hears one, a new
    // text each time, as a save that changes nothing they see is not sent.
    await vi.waitFor(
      async () => {
        await save(user, { bio: `before ${crypto.randomUUID()}` });
        expect(others.profileUpdates()).not.toEqual([]);
        expect(own.profileUpdates()).not.toEqual([]);
      },
      { timeout: 4_000, interval: 50 },
    );
    const hasTheme = (data: Record<string, unknown>) =>
      THEME_FIELDS.some((field) => field in data);
    expect(own.profileUpdates().filter(hasTheme)).toEqual([]);

    await save(user, { ...MIKU, bio: "after" });
    await vi.waitFor(() => {
      expect(others.profileUpdates().at(-1)).toMatchObject({ bio: "after" });
      expect(own.profileUpdates().filter(hasTheme).map(theme)).toEqual([
        ["miku-dark", true, "miku", "system"],
      ]);
    });
    expect(others.profileUpdates().filter(hasTheme)).toEqual([]);

    const seen = await call(
      UserProfileRoute,
      "GET",
      friend,
      `/api/users/${user.id}/profile`,
      undefined,
      { id: user.id },
    );
    expect(seen.status).toBe(200);
    expect(seen.body.user).toMatchObject({ id: user.id, bio: "after" });
    expect(seen.body.user).not.toHaveProperty("theme_family");
    expect(seen.body.user).not.toHaveProperty("theme_mode");
    own.socket.close();
    others.socket.close();
  });
});

describe("a profile from the account webhook", () => {
  it("is announced once, whole and without the theme", async () => {
    const user = await mikuUser();
    const serverId = crypto.randomUUID();
    await run(
      `INSERT INTO servers (id, name, owner_id, created_at) VALUES (?, 'S', ?, ?)`,
      serverId,
      user.id,
      new Date().toISOString(),
    );
    const other = await newUser("other");
    for (const member of [user, other])
      await run(
        `INSERT INTO server_members (server_id, user_id, joined_at) VALUES (?, ?, ?)`,
        serverId,
        member.id,
        new Date().toISOString(),
      );
    const { socket, profileUpdates } = await openGateway(other, serverId);
    const about = () => profileUpdates().filter((d) => d.user_id === user.id);
    const deliver = async (bio: string, imageUrl: string) => {
      const data = { userId: user.id, displayName: "Mik", bio, imageUrl };
      const response = await deliverAccountWebhook("user.updated", data);
      expect(response.status).toBe(200);
    };

    // The subscription has no answer: save until the other account hears one.
    // Not the bio, as one written here wins over the webhook's.
    await vi.waitFor(
      async () => {
        await save(user, { pronouns: crypto.randomUUID().slice(0, 8) });
        expect(about()).not.toEqual([]);
      },
      { timeout: 4_000, interval: 50 },
    );
    await deliver("hello", "https://cdn.test/start.png");
    await vi.waitFor(() =>
      expect(about().at(-1)).toMatchObject({
        display_name: "Mik",
        bio: "hello",
        avatar_url: "https://cdn.test/start.png",
      }),
    );
    expect(Object.keys(about().at(-1)!)).not.toContain("theme_family");

    const last = `https://cdn.test/${crypto.randomUUID()}.png`;
    await deliver("hello", last);
    await deliver("hello", last);
    await deliver("hello", "https://cdn.test/end.png");
    await vi.waitFor(() =>
      expect(about().at(-1)?.avatar_url).toBe("https://cdn.test/end.png"),
    );
    expect(about().filter((d) => d.avatar_url === last)).toHaveLength(1);
    socket.close(1000, "done");
  });
});
