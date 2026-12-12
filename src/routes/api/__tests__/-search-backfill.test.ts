import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setPostgresFactory } from "@/server/postgres";
import { installFakePostgres } from "@/server/__tests__/fake-postgres";
import { fakeSearchD1 } from "@/server/__tests__/fake-search-d1";

const mocks = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  db: {} as unknown,
  requireAuth: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn() }));

vi.mock("@/lib/api-helpers", () => ({
  apiError: (message: string, status = 400, code?: string) =>
    Response.json({ error: message, code }, { status }),
  apiSuccess: (data: unknown, status = 200) => Response.json(data, { status }),
  getDB: () => mocks.db,
  getEnv: () => mocks.env,
  requireAuth: mocks.requireAuth,
}));

import { GET, POST } from "../admin/search/backfill";

const url = "https://yap.test/api/admin/search/backfill";
const post = (query = "") =>
  POST({ request: new Request(url + query, { method: "POST" }) });
const get = () => GET({ request: new Request(url) });

function setup(options: {
  d1?: Parameters<typeof fakeSearchD1>[0];
  env?: Record<string, unknown>;
  pgRows?: unknown[];
}) {
  const pg = installFakePostgres(() => options.pgRows ?? []);
  const d1 = fakeSearchD1(options.d1);
  const send = vi.fn(async () => undefined);
  mocks.db = d1.db;
  mocks.env = {
    SEARCH_ADMIN_USER_IDS: "admin-1, admin-2",
    COLLECTIBLES_ADMIN_USER_IDS: "badge-admin",
    DB: d1.db,
    PG: pg.binding,
    POSTGRES_ENABLED: "true",
    BACKGROUND_TASKS: { send },
    ...options.env,
  };
  return { pg, d1, send };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAuth.mockResolvedValue({ userId: "admin-1" });
});
afterEach(() => setPostgresFactory(null));

describe("POST /api/admin/search/backfill", () => {
  it("passes through an auth failure", async () => {
    const { send } = setup({});
    mocks.requireAuth.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await post()).status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it("is gated by SEARCH_ADMIN_USER_IDS, not the collectibles list", async () => {
    const { send } = setup({});
    mocks.requireAuth.mockResolvedValue({ userId: "badge-admin" });
    const response = await post();
    expect(response.status).toBe(403);
    expect(send).not.toHaveBeenCalled();

    mocks.requireAuth.mockResolvedValue({ userId: "admin-2" });
    expect((await post()).status).toBe(202);
  });

  it("is forbidden for everyone when the list is unset", async () => {
    setup({ env: { SEARCH_ADMIN_USER_IDS: undefined } });
    expect((await post()).status).toBe(403);
  });

  it("starts a backfill from the current generation and takes the lock", async () => {
    const { d1, send } = setup({
      d1: { state: { generation: "6", backfill_running_since: "" } },
    });
    const response = await post();
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ started: true });
    expect(send).toHaveBeenCalledWith(
      { version: 1, task: { type: "search.backfill", generation: "6" } },
      { contentType: "json" },
    );
    expect(d1.calls[0]?.sql).toContain("UPDATE search_index_state");
  });

  it("answers 409 while a backfill is running, without queueing", async () => {
    const { send } = setup({ d1: { changes: 0 } });
    const response = await post();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "SEARCH_BACKFILL_RUNNING",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("starts anyway with ?force=1", async () => {
    const { d1, send } = setup({ d1: { changes: 1 } });
    const response = await post("?force=1");
    expect(response.status).toBe(202);
    expect(d1.calls[0]?.binds[3]).toBe(1);
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not force on other values", async () => {
    const { d1 } = setup({ d1: { changes: 0 } });
    expect((await post("?force=true")).status).toBe(409);
    expect(d1.calls[0]?.binds[3]).toBe(0);
  });

  it("answers 409 and queues nothing when Postgres is off", async () => {
    const { d1, send, pg } = setup({ env: { POSTGRES_ENABLED: undefined } });
    const response = await post();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "POSTGRES_DISABLED",
    });
    expect(send).not.toHaveBeenCalled();
    expect(d1.calls).toHaveLength(0);
    expect(pg.factory).not.toHaveBeenCalled();
  });

  it("answers 409 without a queue", async () => {
    setup({ env: { BACKGROUND_TASKS: undefined } });
    const response = await post();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "QUEUE_UNAVAILABLE",
    });
  });
});

describe("GET /api/admin/search/backfill", () => {
  it("is gated by SEARCH_ADMIN_USER_IDS", async () => {
    setup({});
    mocks.requireAuth.mockResolvedValue({ userId: "badge-admin" });
    expect((await get()).status).toBe(403);
  });

  it("reports the generation, the lock and what Postgres completed", async () => {
    const { pg } = setup({
      d1: {
        state: {
          generation: "8",
          backfill_running_since: "2026-12-11T12:00:00.000Z",
        },
      },
      pgRows: [{ value: "7" }],
    });
    const response = await get();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      generation: "8",
      running_since: "2026-12-11T12:00:00.000Z",
      complete_generation: "7",
    });
    expect(pg.statements).toHaveLength(1);
  });

  it("makes no Postgres call when the flag is off", async () => {
    const { pg } = setup({
      env: { POSTGRES_ENABLED: "false" },
      d1: { state: { generation: "8", backfill_running_since: "" } },
    });
    const response = await get();
    await expect(response.json()).resolves.toEqual({
      generation: "8",
      running_since: null,
      complete_generation: null,
    });
    expect(pg.factory).not.toHaveBeenCalled();
    expect(pg.connectionStringReads).not.toHaveBeenCalled();
  });
});
