import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createSessionCache,
  type SessionCache,
} from "@/server/kova-session-cache";

const hoisted = vi.hoisted(() => ({
  cache: undefined as undefined | SessionCache,
  statements: [] as string[],
}));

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
    getDB: () => ({
      prepare: (sql: string) => {
        hoisted.statements.push(sql);
        const statement = {
          bind: () => statement,
          run: async () => ({ success: true }),
          first: async () => null,
        };
        return statement;
      },
    }),
  };
});

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, checkRateLimitDO: vi.fn(async () => null) };
});

vi.mock("@/services/site-flags.service", () => ({
  isFeatureEnabled: vi.fn(async () => true),
}));

import { POST } from "../auth/sync";

const SECRET = "webhook-secret";

async function signed(payload: unknown, secret = SECRET): Promise<Request> {
  const body = JSON.stringify(payload);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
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
    headers: { "x-webhook-signature": `sha256=${hex}` },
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
  hoisted.statements.length = 0;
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
        "wrong-secret",
      ),
    });
    expect(response.status).toBe(400);
    expect(kv.size).toBe(0);
  });
});
