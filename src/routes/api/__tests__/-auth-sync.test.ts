import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createSessionCache,
  type SessionCache,
} from "@/server/kova-session-cache";

const hoisted = vi.hoisted(() => ({
  cache: undefined as undefined | SessionCache,
  statements: [] as string[],
  binds: [] as Array<{ sql: string; args: unknown[] }>,
  deliveries: new Map<string, unknown>(),
  deliveryKvDown: false,
  /** The first word of each statement, per batch. */
  batches: [] as string[][],
  /** What each read of the profile finds, in order. */
  profiles: [] as Array<Record<string, unknown> | null>,
}));

vi.mock("@/lib/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cache")>();
  return {
    ...actual,
    cacheGetStrict: vi.fn(async (key: string) => {
      if (hoisted.deliveryKvDown) throw new Error("kv down");
      return hoisted.deliveries.get(key) ?? null;
    }),
    cacheSetStrict: vi.fn(async (key: string, value: unknown) => {
      if (hoisted.deliveryKvDown) throw new Error("kv down");
      hoisted.deliveries.set(key, value);
    }),
  };
});

vi.mock("@/server/kova-session-cache", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/server/kova-session-cache")>();
  return { ...actual, liveSessionCache: () => hoisted.cache };
});

vi.mock("@/lib/api-helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-helpers")>();
  return {
    ...actual,
    broadcastToUserServers: vi.fn(async () => undefined),
    setGatewayStatus: vi.fn(async () => "offline"),
    getDB: () => ({
      prepare: (sql: string) => {
        hoisted.statements.push(sql);
        const statement = {
          bind: (...args: unknown[]) => {
            hoisted.binds.push({ sql, args });
            return statement;
          },
          run: async () => ({ success: true }),
          first: async () => null,
          sql,
        };
        return statement;
      },
      batch: async (statements: Array<{ sql: string }>) => {
        hoisted.batches.push(statements.map(({ sql }) => sql.split(" ")[0]!));
        return statements.map(({ sql }) => {
          const row = sql.startsWith("SELECT")
            ? hoisted.profiles.shift()
            : undefined;
          return { results: row ? [row] : [] };
        });
      },
    }),
  };
});

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, checkRateLimitDO: vi.fn(async () => null) };
});

vi.mock("@/services/user-sockets.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/user-sockets.service")>();
  return { ...actual, closeSignedOutSockets: vi.fn(async () => 1) };
});

vi.mock("@/services/site-flags.service", () => ({
  isFeatureEnabled: vi.fn(async () => true),
}));

import { broadcastToUserServers, setGatewayStatus } from "@/lib/api-helpers";
import { closeSignedOutSockets } from "@/services/user-sockets.service";
import { POST } from "../auth/sync";

const SECRET = "webhook-secret";

let deliveryCounter = 0;

/**
 * A signed delivery as Kova sends it: `id` and `timestamp` in the body, the
 * same id in a header. Pass `id` or `timestamp` in the payload to set them;
 * `timestamp: undefined` leaves it out.
 */
async function signed(
  payload: Record<string, unknown>,
  options: { secret?: string; headers?: Record<string, string> } = {},
): Promise<Request> {
  const full = {
    id: `delivery-${++deliveryCounter}`,
    timestamp: Date.now(),
    ...payload,
  };
  const body = JSON.stringify(full);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(options.secret ?? SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)),
  );
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return new Request("https://meet.test/api/auth/sync", {
    method: "POST",
    headers: {
      "x-webhook-signature": `sha256=${hex}`,
      "x-webhook-delivery": String(payload.id ?? full.id),
      "x-webhook-event": String(payload.event),
      ...options.headers,
    },
    body,
  });
}

function world() {
  const kv = new Map<string, unknown>();
  hoisted.cache = createSessionCache({
    edge: () => null,
    kvGet: async (key) => (kv.get(key) as never) ?? null,
    kvSet: async (key, value) => {
      kv.set(key, value);
    },
  });
  return kv;
}

beforeEach(() => {
  (env as unknown as Record<string, unknown>).KOVA_AUTH_WEBHOOK_SECRET = SECRET;
  delete (env as unknown as Record<string, unknown>).KOVA_AUTH_APP_ID;
  delete (env as unknown as Record<string, unknown>).MEETING_ROOM;
  hoisted.statements.length = 0;
  hoisted.binds.length = 0;
  hoisted.deliveries.clear();
  hoisted.deliveryKvDown = false;
  hoisted.batches.length = 0;
  hoisted.profiles.length = 0;
  vi.mocked(broadcastToUserServers).mockClear();
  vi.mocked(setGatewayStatus).mockClear();
  vi.mocked(closeSignedOutSockets).mockReset();
  vi.mocked(closeSignedOutSockets).mockResolvedValue(1);
});

describe("POST /api/auth/sync revocations", () => {
  it("denies every session a session.revoked names", async () => {
    const kv = world();
    const response = await POST({
      request: await signed({
        event: "session.revoked",
        data: {
          userId: "user-1",
          reason: "signed-out-elsewhere",
          sessions: [
            { sid: "sid-a", appId: "app-1" },
            { sid: "sid-b", appId: "app-1" },
          ],
        },
      }),
    });

    expect(response.status).toBe(200);
    expect([...kv.keys()].sort()).toEqual([
      "kova-revoked:session:sid-a",
      "kova-revoked:session:sid-b",
    ]);
    await expect(
      hoisted.cache?.tokenRevoked({
        sub: "user-1",
        sid: "sid-a",
        issuedAtMs: Date.now(),
      }),
    ).resolves.toBe(true);
    await expect(
      hoisted.cache?.tokenRevoked({
        sub: "user-1",
        sid: "sid-other",
        issuedAtMs: Date.now(),
      }),
    ).resolves.toBe(false);
  });

  it("still honours the single sessionId of the earlier shape", async () => {
    const kv = world();
    const response = await POST({
      request: await signed({
        event: "session.deleted",
        data: { userId: "user-1", sessionId: "sid-old" },
      }),
    });

    expect(response.status).toBe(200);
    expect([...kv.keys()]).toEqual(["kova-revoked:session:sid-old"]);
  });

  it("denies the tokens of a deleted user and keeps the existing cleanup", async () => {
    const kv = world();
    const response = await POST({
      request: await signed({
        event: "user.deleted",
        data: { userId: "user-1" },
      }),
    });

    expect(response.status).toBe(200);
    expect([...kv.keys()]).toEqual(["kova-revoked:user:user-1"]);
    expect(
      hoisted.statements.some((sql) => sql.includes("status = 'offline'")),
    ).toBe(true);
    await expect(
      hoisted.cache?.tokenRevoked({
        sub: "user-1",
        sid: "any",
        issuedAtMs: Date.now() - 1000,
      }),
    ).resolves.toBe(true);
  });

  it("fails the delivery when a marker cannot be written, so Kova retries", async () => {
    hoisted.cache = createSessionCache({
      edge: () => null,
      kvGet: async () => null,
      kvSet: async () => {
        throw new Error("kv down");
      },
    });
    const response = await POST({
      request: await signed({
        event: "session.revoked",
        data: { userId: "user-1", sessions: [{ sid: "sid-a" }] },
      }),
    });
    expect(response.status).toBe(503);
  });

  it("refuses a delivery with a bad signature and writes nothing", async () => {
    const kv = world();
    const response = await POST({
      request: await signed(
        {
          event: "session.revoked",
          data: { userId: "u", sessions: [{ sid: "x" }] },
        },
        { secret: "wrong-secret" },
      ),
    });
    expect(response.status).toBe(400);
    expect(kv.size).toBe(0);
  });
});

describe("POST /api/auth/sync replay protection", () => {
  const revoked = (extra: Record<string, unknown> = {}) => ({
    event: "session.revoked",
    data: { userId: "user-1", sessions: [{ sid: "sid-a" }] },
    ...extra,
  });

  it("refuses a stale timestamp and writes nothing", async () => {
    const kv = world();
    const response = await POST({
      request: await signed(revoked({ timestamp: Date.now() - 301_000 })),
    });
    expect(response.status).toBe(400);
    expect(kv.size).toBe(0);
    expect(hoisted.deliveries.size).toBe(0);
  });

  it("refuses a timestamp from the future", async () => {
    const kv = world();
    const response = await POST({
      request: await signed(revoked({ timestamp: Date.now() + 301_000 })),
    });
    expect(response.status).toBe(400);
    expect(kv.size).toBe(0);
  });

  it("accepts a timestamp inside the window", async () => {
    world();
    const response = await POST({
      request: await signed(revoked({ timestamp: Date.now() - 200_000 })),
    });
    expect(response.status).toBe(200);
  });

  it("refuses a missing or non-numeric timestamp", async () => {
    const kv = world();
    for (const timestamp of [undefined, "soon", null]) {
      const response = await POST({
        request: await signed(revoked({ timestamp })),
      });
      expect(response.status).toBe(400);
    }
    expect(kv.size).toBe(0);
  });

  it("refuses a body without a delivery id", async () => {
    const kv = world();
    const response = await POST({
      request: await signed(revoked({ id: undefined })),
    });
    expect(response.status).toBe(400);
    expect(kv.size).toBe(0);
  });

  it("answers a repeated delivery id with 200 and does nothing", async () => {
    const kv = world();
    const first = await POST({
      request: await signed(revoked({ id: "dup-1" })),
    });
    expect(first.status).toBe(200);
    expect(hoisted.deliveries.has("kova-webhook:delivery:dup-1")).toBe(true);
    kv.clear();

    const second = await POST({
      request: await signed(revoked({ id: "dup-1" })),
    });
    expect(second.status).toBe(200);
    expect(kv.size).toBe(0);
  });

  it("does not record the id when the handler fails, so the retry runs", async () => {
    hoisted.cache = createSessionCache({
      edge: () => null,
      kvGet: async () => null,
      kvSet: async () => {
        throw new Error("kv down");
      },
    });
    const failed = await POST({
      request: await signed(revoked({ id: "retry-1" })),
    });
    expect(failed.status).toBe(503);
    expect(hoisted.deliveries.size).toBe(0);

    const kv = world();
    const retried = await POST({
      request: await signed(revoked({ id: "retry-1" })),
    });
    expect(retried.status).toBe(200);
    expect([...kv.keys()]).toEqual(["kova-revoked:session:sid-a"]);
    expect(hoisted.deliveries.has("kova-webhook:delivery:retry-1")).toBe(true);
  });

  it("refuses a delivery header that differs from the body id", async () => {
    const kv = world();
    const response = await POST({
      request: await signed(revoked({ id: "body-id" }), {
        headers: { "x-webhook-delivery": "other-id" },
      }),
    });
    expect(response.status).toBe(400);
    expect(kv.size).toBe(0);
    expect(hoisted.deliveries.size).toBe(0);
  });

  it("answers 503 when the delivery record cannot be read", async () => {
    const kv = world();
    hoisted.deliveryKvDown = true;
    const response = await POST({ request: await signed(revoked()) });
    expect(response.status).toBe(503);
    expect(kv.size).toBe(0);
  });
});

describe("POST /api/auth/sync session.revoked across users and apps", () => {
  const multi = {
    event: "session.revoked",
    data: {
      reason: "password-changed",
      sessions: [
        { sid: "sid-a", userId: "user-1", appId: "yap-app" },
        { sid: "sid-b", userId: "user-2", appId: "yap-app" },
        { sid: "sid-c", userId: "user-3", appId: "other-app" },
      ],
    },
  };

  it("revokes every session of every user without a top-level userId", async () => {
    const kv = world();
    const response = await POST({ request: await signed(multi) });
    expect(response.status).toBe(200);
    expect([...kv.keys()].sort()).toEqual([
      "kova-revoked:session:sid-a",
      "kova-revoked:session:sid-b",
      "kova-revoked:session:sid-c",
    ]);
  });

  it("ignores entries of another app when an app id is configured", async () => {
    (env as unknown as Record<string, unknown>).KOVA_AUTH_APP_ID = "yap-app";
    const kv = world();
    const response = await POST({ request: await signed(multi) });
    expect(response.status).toBe(200);
    expect([...kv.keys()].sort()).toEqual([
      "kova-revoked:session:sid-a",
      "kova-revoked:session:sid-b",
    ]);
  });

  it("acknowledges a delivery whose entries are all for another app", async () => {
    (env as unknown as Record<string, unknown>).KOVA_AUTH_APP_ID = "yap-app";
    const kv = world();
    const response = await POST({
      request: await signed({
        event: "session.revoked",
        data: { sessions: [{ sid: "s", userId: "u", appId: "other-app" }] },
      }),
    });
    expect(response.status).toBe(200);
    expect(kv.size).toBe(0);
  });

  it("refuses a session.revoked that names no user at all", async () => {
    world();
    const response = await POST({
      request: await signed({ event: "session.revoked", data: {} }),
    });
    expect(response.status).toBe(400);
  });
});

describe("POST /api/auth/sync closes the sockets of revoked sessions", () => {
  it("closes each session's sockets under its own user, across users", async () => {
    world();
    const gateway = {};
    (env as unknown as Record<string, unknown>).MEETING_ROOM = gateway;
    const response = await POST({
      request: await signed({
        event: "session.revoked",
        data: {
          reason: "password-changed",
          sessions: [
            { sid: "sid-a", userId: "user-1" },
            { sid: "sid-b", userId: "user-2" },
            { sid: "sid-c", userId: "user-1" },
          ],
        },
      }),
    });

    expect(response.status).toBe(200);
    const calls = vi.mocked(closeSignedOutSockets).mock.calls;
    expect(calls.map(([, user, which]) => [user, which])).toEqual([
      ["user-1", { sessionId: "sid-a" }],
      ["user-2", { sessionId: "sid-b" }],
      ["user-1", { sessionId: "sid-c" }],
    ]);
    // The gateway namespace is the worker's MEETING_ROOM binding.
    expect(
      calls.every(([namespace]) => (namespace as unknown) === gateway),
    ).toBe(true);
  });

  it("uses the event's user for entries that name none, and for a session.deleted sessionId", async () => {
    world();
    const revoked = await POST({
      request: await signed({
        event: "session.revoked",
        data: { userId: "user-1", sessions: [{ sid: "sid-a" }] },
      }),
    });
    const deleted = await POST({
      request: await signed({
        event: "session.deleted",
        data: { userId: "user-9", sessionId: "sid-old" },
      }),
    });

    expect(revoked.status).toBe(200);
    expect(deleted.status).toBe(200);
    expect(
      vi.mocked(closeSignedOutSockets).mock.calls.map(([, u, w]) => [u, w]),
    ).toEqual([
      ["user-1", { sessionId: "sid-a" }],
      ["user-9", { sessionId: "sid-old" }],
    ]);
  });

  it("does not close sockets of entries for another app", async () => {
    (env as unknown as Record<string, unknown>).KOVA_AUTH_APP_ID = "yap-app";
    world();
    const response = await POST({
      request: await signed({
        event: "session.revoked",
        data: {
          sessions: [
            { sid: "mine", userId: "user-1", appId: "yap-app" },
            { sid: "theirs", userId: "user-2", appId: "other-app" },
          ],
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(
      vi.mocked(closeSignedOutSockets).mock.calls.map(([, u, w]) => [u, w]),
    ).toEqual([["user-1", { sessionId: "mine" }]]);
  });

  it("still answers 200 when closing a session's sockets rejects, and closes the rest", async () => {
    const kv = world();
    vi.mocked(closeSignedOutSockets).mockRejectedValueOnce(
      new Error("gateway down"),
    );
    const response = await POST({
      request: await signed({
        event: "session.revoked",
        data: {
          sessions: [
            { sid: "sid-a", userId: "user-1" },
            { sid: "sid-b", userId: "user-2" },
          ],
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(closeSignedOutSockets).toHaveBeenCalledTimes(2);
    expect([...kv.keys()].sort()).toEqual([
      "kova-revoked:session:sid-a",
      "kova-revoked:session:sid-b",
    ]);
  });

  it("closes nothing when the marker cannot be written (503, Kova retries)", async () => {
    hoisted.cache = createSessionCache({
      edge: () => null,
      kvGet: async () => null,
      kvSet: async () => {
        throw new Error("kv down");
      },
    });
    const response = await POST({
      request: await signed({
        event: "session.revoked",
        data: { userId: "user-1", sessions: [{ sid: "sid-a" }] },
      }),
    });

    expect(response.status).toBe(503);
    expect(closeSignedOutSockets).not.toHaveBeenCalled();
  });

  it.each(["user.deleted", "user.updated", "user.signUp", "test.ping"])(
    "%s does not close any sockets",
    async (event) => {
      world();
      const response = await POST({
        request: await signed({
          event,
          data: { userId: "user-1", username: "someone" },
        }),
      });

      expect(response.status).toBe(200);
      expect(closeSignedOutSockets).not.toHaveBeenCalled();
    },
  );
});

describe("POST /api/auth/sync user.deleted", () => {
  it.each([
    ["answers", async () => "offline"],
    ["fails", async () => null],
    ["hangs", () => new Promise<null>(() => {})],
  ])("sets the user offline when the gateway %s", async (_how, gateway) => {
    const kv = world();
    vi.mocked(setGatewayStatus).mockImplementationOnce(() => {
      // A gateway that hangs must not keep the marker from being written.
      expect(kv.size).toBe(1);
      return gateway();
    });
    const response = await POST({
      request: await signed({
        event: "user.deleted",
        data: { userId: "user-1" },
      }),
    });
    expect(response.status).toBe(200);
    expect(setGatewayStatus).toHaveBeenCalledExactlyOnceWith(
      "user-1",
      "offline",
      { final: true },
    );
  });
});

describe("POST /api/auth/sync profile events", () => {
  const ROW = {
    id: "user-1",
    username: "someone",
    display_name: "Some One",
    avatar_url: null,
    bio: "hi",
    dm_permission: "everyone",
    theme_preference: "dark",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
  const profileUpdates = () =>
    hoisted.binds.filter((entry) => entry.sql.includes("UPDATE users SET\n"));

  it.each(["user.updated", "user.update", "user.fieldsUpdated"])(
    "%s updates the profile from the payload and broadcasts it",
    async (event) => {
      world();
      hoisted.profiles.push(ROW, {
        ...ROW,
        username: "newname",
        display_name: "New Name",
      });
      const response = await POST({
        request: await signed({
          event,
          data: {
            userId: "user-1",
            username: "newname",
            displayName: "New Name",
            avatarUrl: "https://cdn.test/a.png",
          },
        }),
      });
      expect(response.status).toBe(200);
      expect(hoisted.batches).toEqual([["SELECT", "UPDATE", "SELECT"]]);
      const [update] = profileUpdates();
      expect(update?.args).toEqual([
        "newname",
        "New Name",
        1,
        "https://cdn.test/a.png",
        null,
        "user-1",
      ]);
      expect(broadcastToUserServers).toHaveBeenCalledWith(
        "user-1",
        "USER_PROFILE_UPDATE",
        expect.objectContaining({
          user_id: "user-1",
          username: "newname",
          display_name: "New Name",
          bio: "hi",
          updated_at: ROW.updated_at,
        }),
      );
      // Everyone who shares a server hears this one: no theme in it.
      const [, , told] = vi.mocked(broadcastToUserServers).mock.calls[0]!;
      expect(told).not.toHaveProperty("theme_preference");
      expect(told).not.toHaveProperty("theme_sync_enabled");
      expect(told).not.toHaveProperty("dm_permission");
    },
  );

  it.each(["user.updated", "user.signUp"])(
    "%s that changes nothing others see tells nobody",
    async (event) => {
      world();
      hoisted.profiles.push(ROW, { ...ROW, dm_permission: "friends" });
      const response = await POST({
        request: await signed({
          event,
          data: { userId: "user-1", username: ROW.username },
        }),
      });
      expect(response.status).toBe(200);
      expect(hoisted.profiles).toEqual([]);
      expect(broadcastToUserServers).not.toHaveBeenCalled();
    },
  );

  it("user.avatarUpdated writes the avatar and leaves the username alone", async () => {
    world();
    hoisted.profiles.push(ROW, {
      ...ROW,
      avatar_url: "https://cdn.test/b.png",
    });
    const response = await POST({
      request: await signed({
        event: "user.avatarUpdated",
        data: { userId: "user-1", imageUrl: "https://cdn.test/b.png" },
      }),
    });
    expect(response.status).toBe(200);
    const [update] = profileUpdates();
    expect(update?.args[0]).toBeNull();
    expect(update?.args.slice(2, 4)).toEqual([1, "https://cdn.test/b.png"]);
    expect(broadcastToUserServers).toHaveBeenCalledTimes(1);
  });

  it("user.fieldsUpdated without an avatar key keeps the stored avatar", async () => {
    world();
    const response = await POST({
      request: await signed({
        event: "user.fieldsUpdated",
        data: { userId: "user-1", firstName: "Ada", lastName: "L" },
      }),
    });
    expect(response.status).toBe(200);
    const [update] = profileUpdates();
    expect(update?.args[0]).toBeNull();
    expect(update?.args.slice(1, 4)).toEqual(["Ada L", 0, null]);
  });

  it("user.signUp still creates the profile", async () => {
    world();
    const response = await POST({
      request: await signed({
        event: "user.signUp",
        data: { userId: "user-1", username: "fresh" },
      }),
    });
    expect(response.status).toBe(200);
    expect(
      hoisted.statements.some((sql) => sql.includes("INSERT INTO users")),
    ).toBe(true);
  });

  it.each([
    "user.emailVerified",
    "user.passwordChanged",
    "user.wallpaperUpdated",
  ])("%s is acknowledged and changes nothing", async (event) => {
    const kv = world();
    const response = await POST({
      request: await signed({ event, data: { userId: "user-1" } }),
    });
    expect(response.status).toBe(200);
    expect(hoisted.statements).toEqual([]);
    expect(kv.size).toBe(0);
    expect(broadcastToUserServers).not.toHaveBeenCalled();
  });

  it("answers the dashboard's test.ping, which carries no user, with 2xx", async () => {
    const kv = world();
    const response = await POST({
      request: await signed({
        event: "test.ping",
        data: { message: "Test webhook", endpointId: "endpoint-1" },
      }),
    });
    expect(response.status).toBe(200);
    expect(hoisted.statements).toEqual([]);
    expect(broadcastToUserServers).not.toHaveBeenCalled();
    expect(kv.size).toBe(0);
  });
});
