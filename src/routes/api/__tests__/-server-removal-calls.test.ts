import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Kick, ban, leave and server deletion through the real handlers: the
// server's voice rooms are asked after the removal, and neither a failing nor
// a hanging room changes or delays the answer.

const mocks = vi.hoisted(() => ({
  log: [] as string[],
  getDB: vi.fn(),
  getEnv: vi.fn(),
  requireAuth: vi.fn(),
  waitUntil: vi.fn(),
  removed: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ waitUntil: mocks.waitUntil, env: {} }));
vi.mock("@/lib/api-helpers", () => ({
  apiError: (message: string, status: number) =>
    Response.json({ error: message }, { status }),
  apiSuccess: (data: unknown, status = 200) => Response.json(data, { status }),
  getBucket: () => ({ delete: vi.fn() }),
  getDB: mocks.getDB,
  getEnv: mocks.getEnv,
  requireAuth: mocks.requireAuth,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () => null,
  RATE_LIMITS: { DEFAULT: {} },
}));
vi.mock("@/lib/validate-body", () => ({
  readJsonBody: vi.fn(),
  validateBody: async () => ({ user_id: "user-2" }),
}));
vi.mock("@/lib/background-tasks", () => ({ scheduleSearchPurge: vi.fn() }));
vi.mock("@/lib/require-permission", () => ({ requirePermission: vi.fn() }));
vi.mock("@/services/r2-cleanup.service", () => ({
  recordR2CleanupFailure: vi.fn(),
  retryR2Cleanup: vi.fn(),
}));
vi.mock("@/services/server.service", () => ({
  kickMember: mocks.removed,
  leaveServer: mocks.removed,
  deleteServer: mocks.removed,
  updateServer: vi.fn(),
}));
vi.mock("@/services/ban.service", () => ({
  banUser: mocks.removed,
  listBans: vi.fn(),
  unbanUser: vi.fn(),
}));
vi.mock("@/services/service-helpers", () => ({
  executeAuditLog: vi.fn(),
  executeBroadcast: vi.fn(),
  executeInvalidation: vi.fn(),
}));

import { Route as BansRoute } from "../servers/$id/bans";
import { DELETE as removeMember } from "../servers/$id/members/$userId";
import { DELETE as deleteServerRoute } from "../servers/$id/settings";

const banRoute = (
  BansRoute.options as unknown as {
    server: { handlers: { POST: typeof removeMember } };
  }
).server.handlers.POST;

const call = (handler: typeof removeMember, params: Record<string, string>) =>
  handler({
    request: new Request("https://meet.test/api/servers/server-1", {
      method: "DELETE",
    }),
    params,
  });

/** Every room request, as `<namespace> <slug> <path> <body>`. */
function rooms(answer: () => Promise<Response>) {
  const namespace = (label: string) => ({
    idFromName: (name: string) => name,
    get: (slug: string) => ({
      fetch: (url: string, init: { body: string }) => {
        mocks.log.push(
          `${label} ${slug} ${new URL(url).pathname} ${init.body}`,
        );
        return answer();
      },
    }),
  });
  return {
    MEETING_ROOM: namespace("meeting"),
    VOICE_ROOM: namespace("voice"),
  };
}

const ok = async () =>
  Response.json({
    closed: 1,
    participant_ids: ["p-1"],
    participants: [{ participant_id: "p-1", user_id: "user-2" }],
  });

let voiceChannels: string[] = [];
/** What a membership lookup answers. */
let member: () => Promise<object | null>;
const work = () =>
  Promise.all(mocks.waitUntil.mock.calls.map(([promise]) => promise));

const cases = [
  {
    name: "kick",
    userId: "user-2",
    run: () => call(removeMember, { id: "server-1", userId: "user-2" }),
  },
  {
    name: "ban",
    userId: "user-2",
    run: () => call(banRoute, { id: "server-1" }),
  },
  {
    name: "leave",
    userId: "user-1",
    run: () => call(removeMember, { id: "server-1", userId: "@me" }),
  },
  {
    name: "server deletion",
    userId: null,
    run: () => call(deleteServerRoute, { id: "server-1" }),
  },
];

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  mocks.log.length = 0;
  voiceChannels = ["vc-1", "vc-2"];
  member = async () => null;
  mocks.requireAuth.mockReset().mockResolvedValue({ userId: "user-1" });
  mocks.waitUntil.mockReset();
  mocks.getEnv.mockReset().mockReturnValue(rooms(ok));
  mocks.getDB.mockReset().mockReturnValue({
    prepare: () => ({
      bind: () => ({
        first: () => member(),
        all: async () => ({
          results: voiceChannels.map((id) => ({ id })),
        }),
      }),
    }),
  });
  mocks.removed.mockReset().mockImplementation(async () => {
    mocks.log.push("removed");
    return {
      broadcasts: [],
      auditLog: {},
      soundboardFileKeys: [],
      cacheKeysToInvalidate: [],
      channelIds: ["vc-1", "vc-2", "text-1"],
      voiceChannelIds: voiceChannels,
    };
  });
});

describe.each(cases)("$name", ({ run, userId }) => {
  const expected = (slug: string) => [
    `meeting ${slug} /admin/disconnect-user`,
    `voice ${slug} /disconnect-participant`,
  ];

  it("asks the server's voice rooms after the removal", async () => {
    const response = await run();
    await work();

    expect(response.status).toBeLessThan(300);
    expect(mocks.log[0]).toBe("removed");
    const asked = mocks.log.slice(1);
    expect(
      asked.map((line) => line.split(" ").slice(0, 3).join(" ")).sort(),
    ).toEqual(
      [
        ...expected("voice-server-1-vc-1"),
        ...expected("voice-server-1-vc-2"),
      ].sort(),
    );
    const meeting = asked
      .filter((line) => line.startsWith("meeting"))
      .map((line) => JSON.parse(line.slice(line.indexOf("{"))));
    for (const body of meeting) {
      if (userId) expect(body).toMatchObject({ user_id: userId });
      else expect(body).toMatchObject({ everyone: true });
    }
  });

  it.each([
    ["failing", () => Promise.reject(new Error("room down"))],
    ["hanging", () => new Promise<Response>(() => {})],
  ])("answers as usual with a %s room", async (_label, answer) => {
    vi.useFakeTimers();
    mocks.getEnv.mockReturnValue(rooms(answer));

    const response = await run();

    expect(response.status).toBeLessThan(300);
    expect(mocks.waitUntil).toHaveBeenCalledOnce();
    // A failing room is asked again: not in a later test.
    await vi.runAllTimersAsync();
  });

  it("asks only a few rooms at a time, all of them in the end", async () => {
    voiceChannels = Array.from({ length: 20 }, (_, index) => `vc-${index}`);
    let inFlight = 0;
    let most = 0;
    mocks.getEnv.mockReturnValue(
      rooms(async () => {
        most = Math.max(most, ++inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        return ok();
      }),
    );

    await run();
    await work();

    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(6);
    expect(mocks.log.filter((line) => line.startsWith("meeting"))).toHaveLength(
      20,
    );
  });

  const roomsAsked = async () => {
    voiceChannels = Array.from({ length: 20 }, (_, index) => `vc-${index}`);
    await run();
    await work();
    return mocks.log.filter((line) => line.startsWith("meeting")).length;
  };

  it("asks no further rooms once the person is a member again", async () => {
    mocks.getEnv.mockReturnValue(
      rooms(async () => {
        member = async () => ({ present: 1 });
        return ok();
      }),
    );

    // A deleted server has no members to come back.
    expect(await roomsAsked()).toBe(userId ? 6 : 20);
  });

  it("asks every room when the membership lookup fails", async () => {
    member = () => Promise.reject(new Error("D1 is unavailable"));

    expect(await roomsAsked()).toBe(20);
  });

  it("asks no room in a server without voice channels", async () => {
    voiceChannels = [];

    const response = await run();
    await work();

    expect(response.status).toBeLessThan(300);
    expect(mocks.log).toEqual(["removed"]);
  });
});

it("logs a failed room listing without the error's message", async () => {
  mocks.getDB.mockReturnValue({
    prepare: () => ({
      bind: () => ({
        all: () => Promise.reject(new Error("D1 failed for user-2")),
      }),
    }),
  });
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});

  await cases[0].run();
  await work();

  const lines = logged.mock.calls.map((args) => args.join(" ")).join("\n");
  expect(lines).toContain("server_calls_end_failed");
  expect(lines).not.toContain("user-2");
  logged.mockRestore();
});
