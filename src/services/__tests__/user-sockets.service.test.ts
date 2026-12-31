import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/logger";
import {
  disconnectUserEverywhere,
  endCallsBetween,
  endServerCallsAfterResponse,
  recheckCallAccessAfterResponse,
} from "@/services/user-sockets.service";

interface Asked {
  channelId: string;
  path: string;
  userId?: string;
  /** Whose media is to end; null for the request that ends the sessions. */
  media: string | null;
  /** Milliseconds since the removal. */
  at: number;
}
type Answer = (
  asked: Asked,
  nth: number,
) => Response | { after: number; response: Response } | "silent" | "fails";

const ended = (...people: string[]) =>
  Response.json({
    closed: people.length,
    participant_ids: people,
    participants: people.map((id) => ({ participant_id: id, user_id: id })),
  });

/** Voice rooms that take 10 ms per request and answer as `answer` says. */
function rooms(answer: Answer) {
  const started = Date.now();
  const asked: Asked[] = [];
  const open = { now: 0, most: 0 };
  const namespace = {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      fetch: async (
        url: string,
        init: { signal: AbortSignal; body: string },
      ) => {
        const request: Asked = {
          channelId: name.replace("voice-server-", ""),
          path: new URL(url).pathname,
          userId: (JSON.parse(init.body) as { user_id?: string }).user_id,
          media: url.endsWith("/disconnect-participant")
            ? (JSON.parse(init.body) as { participant_id: string })
                .participant_id
            : null,
          at: Date.now() - started,
        };
        asked.push(request);
        open.now += 1;
        open.most = Math.max(open.most, open.now);
        try {
          const same = asked.filter(
            ({ channelId, path, media }) =>
              channelId === request.channelId &&
              path === request.path &&
              media === request.media,
          );
          const given = answer(request, same.length);
          const { after, response } =
            typeof given === "object" && "after" in given
              ? given
              : { after: 10, response: given };
          await new Promise<void>((resolve, reject) => {
            init.signal.addEventListener("abort", () =>
              reject(init.signal.reason),
            );
            if (response !== "silent") setTimeout(resolve, after);
          });
          if (response === "silent" || response === "fails") {
            throw new Error("room restarted");
          }
          return response;
        } finally {
          open.now -= 1;
        }
      },
    }),
  } as unknown as DurableObjectNamespace;
  const times = (id: string, media: string | null = null) =>
    asked
      .filter((one) => one.channelId === id && one.media === media)
      .map(({ at }) => at);
  return {
    asked,
    open,
    times,
    env: { MEETING_ROOM: namespace, VOICE_ROOM: namespace },
  };
}

/**
 * Ends `userId`'s calls, or everyone's, and returns how long that took. `back`
 * answers, one after another, whether they are back in the server.
 */
async function endAll(
  env: Parameters<typeof endServerCallsAfterResponse>[0],
  channelIds: string[],
  userId: string | null = null,
  back: Array<boolean | "fails"> = [],
) {
  const db = {
    prepare: () => ({
      bind: () => ({
        first: async () => {
          const answer = back.shift();
          if (answer === "fails") throw new Error("no answer");
          return answer ? {} : null;
        },
      }),
    }),
  } as unknown as D1Database;
  const started = Date.now();
  let took: number | null = null;
  endServerCallsAfterResponse(
    env,
    db,
    "server",
    userId,
    (promise) => {
      void promise.then(() => {
        took = Date.now() - started;
      });
    },
    channelIds,
  );
  await vi.advanceTimersByTimeAsync(60_000);
  return took;
}

const channels = (count: number) =>
  Array.from({ length: count }, (_, index) => `c${index + 1}`);
const incomplete = (failed: number) => [
  ["server_calls_end_incomplete", { serverId: "server", failed }],
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(logger, "warn").mockImplementation(() => {});
  vi.spyOn(logger, "error").mockImplementation(() => {});
  // The real one does not follow the fake clock.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    if (!Number.isInteger(ms)) throw new RangeError("not an integer");
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("timed out")), ms);
    return controller.signal;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ending a server's calls behind the response", () => {
  it.each([
    ["one person's", "user"],
    ["everyone's", null],
  ])("never has more than six requests open for %s", async (_name, userId) => {
    const ids = channels(20);
    const people = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"];
    // Every other room is late once, with the sessions or with one's media.
    const { env, open, times } = rooms(({ channelId, media }, nth) => {
      const index = ids.indexOf(channelId);
      if (nth === 1 && index % 4 === 1 && media === null) return "silent";
      if (nth === 1 && index % 4 === 3 && media === "p3") return "silent";
      return media === null ? ended(...people) : ended();
    });

    await endAll(env, ids, userId);

    expect(open).toEqual({ now: 0, most: 6 });
    for (const id of ids) {
      for (const person of people) {
        expect(times(id, person).length).toBeGreaterThan(0);
      }
    }
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("asks every room once before the late ones again", async () => {
    const ids = channels(7);
    const { env, times } = rooms(({ channelId }, nth) =>
      channelId !== "c7" && nth === 1 ? "silent" : ended(),
    );

    await endAll(env, ids);

    expect(times("c7")).toEqual([3_000]);
    for (const id of ids.slice(0, 6)) expect(times(id)).toEqual([0, 4_010]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("gives a room that never answers up within 20 s", async () => {
    const { env, times } = rooms(({ channelId }) =>
      channelId === "c1" ? "silent" : ended(),
    );

    expect(await endAll(env, channels(2))).toBe(20_000);

    expect(times("c1")).toHaveLength(2);
    expect(times("c2")).toHaveLength(1);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(1));
  });

  it("shares the rest of the time between all late rooms", async () => {
    const ids = channels(14);
    // The last ones would answer if they got their turn.
    const { env, times } = rooms(({ channelId }, nth) =>
      nth === 2 && ids.indexOf(channelId) >= 12 ? ended() : "silent",
    );

    expect(await endAll(env, ids)).toBeLessThanOrEqual(20_000);

    for (const id of ids) expect(times(id)).toHaveLength(2);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(12));
  });

  it("asks again only for the media that is left", async () => {
    // Asked twice, the room would find nobody and name nobody.
    const { env, times } = rooms(({ media }, nth) => {
      if (media === "p2" && nth === 1) return "silent";
      return media === null && nth === 1 ? ended("p1", "p2", "p3") : ended();
    });

    await endAll(env, ["c1"], "user");

    expect(times("c1")).toHaveLength(1);
    expect(times("c1", "p1")).toHaveLength(1);
    expect(times("c1", "p2")).toHaveLength(2);
    expect(times("c1", "p3")).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("asks for everyone's media at once when one is late", async () => {
    const { env, times } = rooms(({ media }) => {
      if (media === "p1") return "silent";
      return media === null ? ended("p1", "p2", "p3") : ended();
    });

    await endAll(env, ["c1"]);

    expect(times("c1", "p1")).toEqual([10, 4_010]);
    expect(times("c1", "p2")).toEqual([10]);
    expect(times("c1", "p3")).toEqual([10]);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(1));
  });

  it("does not let a large call with hanging media hold up the rest", async () => {
    const people = Array.from({ length: 50 }, (_, index) => `p${index + 1}`);
    const { env, open, times } = rooms(({ channelId, media }) => {
      if (channelId !== "c1") return ended();
      return media === null ? ended(...people) : "silent";
    });

    expect(await endAll(env, channels(8))).toBe(20_000);

    // One turn of six, not nine of them.
    expect(times("c7")).toEqual([3_010]);
    expect(times("c8")).toEqual([3_010]);
    expect(open.most).toBe(6);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(1));
  });

  it("asks once for everyone's media in a large healthy call", async () => {
    const people = Array.from({ length: 50 }, (_, index) => `p${index + 1}`);
    const { env, times } = rooms(({ media }) =>
      media === null ? ended(...people) : ended(),
    );

    await endAll(env, ["c1"]);

    expect(times("c1")).toHaveLength(1);
    for (const person of people) expect(times("c1", person)).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("stops after 20 s and counts the rooms it did not get to", async () => {
    const { env, times } = rooms(() => "silent");

    expect(await endAll(env, channels(60))).toBeLessThan(20_010);

    expect(times("c42")).toEqual([18_000]);
    expect(times("c43")).toEqual([]);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(60));
  });

  it("stops after 20 s with hanging media in every room of a group", async () => {
    const people = Array.from({ length: 50 }, (_, index) => `p${index + 1}`);
    const { env, open } = rooms(({ media }) =>
      media === null ? ended(...people) : "silent",
    );

    expect(await endAll(env, channels(8))).toBeLessThan(20_010);

    expect(open).toEqual({ now: 0, most: 6 });
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(8));
  });

  it("asks a room that failed again after a moment, and no more", async () => {
    const { env, times } = rooms(({ channelId }) =>
      channelId === "c1" ? "fails" : ended(),
    );

    await endAll(env, channels(2));

    expect(times("c1")).toEqual([0, 1_010]);
    expect(times("c2")).toEqual([0]);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(1));
  });

  it("does not repeat a request that was refused", async () => {
    const refused = () => Response.json({ error: "invalid" }, { status: 400 });
    const { env, times } = rooms(({ channelId, media }) =>
      channelId === "c1" || media === "p1" ? refused() : ended("p1", "p2"),
    );

    await endAll(env, channels(2));

    expect(times("c1")).toHaveLength(1);
    expect(times("c2", "p1")).toHaveLength(1);
    expect(times("c2", "p2")).toHaveLength(1);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(2));
  });

  it.each([
    ["the person is back", true, []],
    ["it is unknown whether the person is back", "fails", incomplete(1)],
  ] as const)("does not ask again when %s", async (_name, back, errors) => {
    const { env, times } = rooms(() => "fails");

    await endAll(env, ["c1"], "user", [false, back, back]);

    expect(times("c1")).toHaveLength(1);
    expect(vi.mocked(logger.error).mock.calls).toEqual(errors);
  });

  it("ends the media of an ended session even when the person is back", async () => {
    const { env, times } = rooms(({ media }, nth) => {
      if (media === null) return ended("p1");
      return nth === 1 ? "fails" : ended();
    });

    await endAll(env, ["c1"], "user", [false, true, true]);

    expect(times("c1")).toHaveLength(1);
    expect(times("c1", "p1")).toHaveLength(2);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

/** What the caller got and when, and when the work was done. */
async function behindResponse<T>(
  work: (waitUntil: (promise: Promise<unknown>) => void) => Promise<T>,
) {
  const started = Date.now();
  const seen: { answer?: T; answeredAt?: number; doneAt?: number } = {};
  void work((promise) => {
    void promise.then(() => {
      seen.doneAt = Date.now() - started;
    });
  }).then((answer) => {
    seen.answer = answer;
    seen.answeredAt = Date.now() - started;
  });
  await vi.advanceTimersByTimeAsync(60_000);
  return seen;
}

describe("disconnecting a user everywhere", () => {
  const INTROSPECT = "/admin/introspect";

  /** A gateway that has the user in `ids` and closes one socket of theirs. */
  const gateway = (ids: string[], path: string) =>
    path === INTROSPECT
      ? Response.json({
          voice_channels: ids.map((id) => ({
            channel_id: id,
            members: [{ user_id: "user" }],
          })),
        })
      : Response.json({ closed: 1 });

  const disconnect = (
    env: ReturnType<typeof rooms>["env"],
    channel: () => Promise<unknown> = async () => ({ server_id: "server" }),
  ) => {
    const db = {
      prepare: () => ({ bind: () => ({ first: channel }) }),
    } as unknown as D1Database;
    return behindResponse((waitUntil) =>
      disconnectUserEverywhere(
        { db, meetingRooms: env.MEETING_ROOM, voiceRooms: env.VOICE_ROOM },
        "user",
        "Suspended",
        waitUntil,
      ),
    );
  };
  const incomplete = (failed: number) => [
    ["user_disconnect_incomplete", { failed }],
  ];

  it("counts what the gateway and the rooms closed", async () => {
    const { env } = rooms(({ channelId, path, media }) => {
      if (channelId === "global-gateway") return gateway(["c1", "c2"], path);
      return media === null ? ended(`${channelId}-p`) : ended();
    });

    const seen = await disconnect(env);

    expect(seen.answer).toEqual({ closed: 3, complete: true });
    expect(seen.answeredAt).toBeLessThan(100);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("answers after 3 s and asks a late room again behind it", async () => {
    const { env, times } = rooms(({ channelId, path, media }, nth) => {
      if (channelId === "global-gateway") return gateway(["c1"], path);
      if (media !== null) return ended();
      return nth === 1 ? "silent" : ended("p1");
    });

    const seen = await disconnect(env);

    expect(seen.answer).toEqual({ closed: 1, complete: false });
    expect(seen.answeredAt).toBe(3_000);
    expect(times("c1")).toHaveLength(2);
    expect(times("c1", "p1")).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("asks for all their media when one is late", async () => {
    const { env, times } = rooms(({ channelId, path, media }) => {
      if (channelId === "global-gateway") return gateway(["c1", "c2"], path);
      if (media === "p1") return "silent";
      if (media !== null) return ended();
      return channelId === "c1" ? ended("p1", "p2") : ended("p3");
    });

    await disconnect(env);

    expect(times("c1", "p1")).toHaveLength(2);
    expect(times("c1", "p2")).toHaveLength(1);
    expect(times("c2", "p3")).toHaveLength(1);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(1));
  });

  it("does not wait for a late list of calls, but still uses it", async () => {
    const { env, asked, times } = rooms(({ channelId, path }) => {
      if (channelId !== "global-gateway") return ended();
      const response = gateway(["c1"], path);
      return path === INTROSPECT ? { after: 5_000, response } : response;
    });

    const seen = await disconnect(env);

    expect(asked.map(({ path, at }) => [path, at])).toEqual([
      [INTROSPECT, 0],
      ["/admin/disconnect-user", 3_000],
      ["/admin/disconnect-user", 5_000],
    ]);
    expect(times("c1")).toEqual([5_000]);
    expect(seen.answer).toEqual({ closed: 0, complete: false });
    expect(seen.answeredAt).toBe(3_000);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("ends their calls while the gateway's disconnect hangs", async () => {
    const { env, times } = rooms(({ channelId, path }) => {
      if (channelId !== "global-gateway") return ended("p1");
      return path === INTROSPECT ? gateway(["c1"], path) : "silent";
    });

    const seen = await disconnect(env);

    expect(times("c1")).toEqual([10]);
    expect(times("c1", "p1")).toEqual([20]);
    expect(seen.answer).toEqual({ closed: 1, complete: false });
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(1));
  });

  it.each(["global-gateway", "c1"])(
    "does not call the count complete when an answer of %s was lost",
    async (lost) => {
      const { env } = rooms(({ channelId, path, media }, nth) => {
        if (
          path === "/admin/disconnect-user" &&
          channelId === lost &&
          nth === 1
        ) {
          return "fails";
        }
        if (channelId === "global-gateway") return gateway(["c1"], path);
        return media === null ? ended("p1") : ended();
      });

      const seen = await disconnect(env);

      expect(seen.answer).toEqual({ closed: 2, complete: false });
      expect(logger.error).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "the gateway refuses",
      () => Response.json({ error: "invalid" }, { status: 400 }),
      undefined,
      { closed: 0, complete: false },
      2,
    ],
    [
      "a call's room cannot be looked up",
      ({ path }: Asked) => gateway(["c1"], path),
      async () => {
        throw new Error("no answer");
      },
      { closed: 1, complete: false },
      1,
    ],
  ])("reports it when %s", async (_name, answer, channel, outcome, failed) => {
    const { env } = rooms(answer);

    expect((await disconnect(env, channel)).answer).toEqual(outcome);

    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(failed));
  });

  it("gives up within 20 s when nothing answers", async () => {
    const { env } = rooms(() => "silent");

    const seen = await disconnect(env);

    expect(seen.answer).toEqual({ closed: 0, complete: false });
    expect(seen.answeredAt).toBe(3_000);
    expect(seen.doneAt).toBeLessThan(20_010);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(2));
  });

  it("never has more than six requests open", async () => {
    const ids = channels(20);
    const { env, open, times } = rooms(({ channelId, path, media }) => {
      if (channelId === "global-gateway") return gateway(ids, path);
      return media === null
        ? ended("p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8")
        : ended();
    });

    await disconnect(env);

    expect(open).toEqual({ now: 0, most: 6 });
    for (const id of ids) expect(times(id, "p8")).toHaveLength(1);
  });
});

describe("ending calls between two people", () => {
  const block = (env: ReturnType<typeof rooms>["env"]) =>
    behindResponse((waitUntil) =>
      endCallsBetween(
        { meetingRooms: env.MEETING_ROOM, voiceRooms: env.VOICE_ROOM },
        "a",
        "b",
        waitUntil,
      ),
    );
  const incomplete = (failed: number) => [
    ["block_calls_end_incomplete", { failed }],
  ];

  it("asks for both people's media", async () => {
    const { env, times } = rooms(({ media }) => {
      if (media === "p1") return "silent";
      return media === null ? ended("p1", "p2") : ended();
    });

    await block(env);

    // Each of the two is asked for, and what is late once more.
    expect(times("dm-call-a-b", "p1")).toHaveLength(4);
    expect(times("dm-call-a-b", "p2")).toHaveLength(2);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(2));
  });

  it("answers at once when everything does", async () => {
    const { env } = rooms(() => ended());

    expect((await block(env)).answeredAt).toBeLessThan(100);

    expect(logger.error).not.toHaveBeenCalled();
  });

  it("answers after 3 s and asks a late call again behind it", async () => {
    const { env, times } = rooms(({ channelId }, nth) =>
      channelId === "dm-call-a-b" && nth <= 2 ? "silent" : ended(),
    );

    expect((await block(env)).answeredAt).toBe(3_000);

    expect(times("dm-call-a-b")).toHaveLength(4);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("ends the ring when the gateway failed once or is late", async () => {
    const { env, times } = rooms(({ channelId }, nth) => {
      if (channelId !== "global-gateway") return ended();
      return nth === 1 ? "fails" : { after: 5_000, response: ended() };
    });

    expect((await block(env)).answeredAt).toBe(3_000);

    expect(times("global-gateway")).toEqual([0, 1_010]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("gives up within 20 s when nothing answers", async () => {
    const { env } = rooms(() => "silent");

    const seen = await block(env);

    expect(seen.answeredAt).toBe(3_000);
    expect(seen.doneAt).toBeLessThan(20_010);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(3));
  });
});

describe("asking a server's voice rooms who may stay", () => {
  const recheck = async (
    env: ReturnType<typeof rooms>["env"],
    ids: string[],
    only?: { channelId?: string; userId?: string },
  ) => {
    const db = {
      prepare: () => ({
        bind: () => ({
          all: async () => ({ results: ids.map((id) => ({ id })) }),
        }),
      }),
    } as unknown as D1Database;
    const started = Date.now();
    let took: number | null = null;
    recheckCallAccessAfterResponse(
      env,
      db,
      "server",
      (promise) => {
        void promise.then(() => {
          took = Date.now() - started;
        });
      },
      only,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    return took;
  };
  const incomplete = (failed: number) => [
    ["call_access_recheck_incomplete", { serverId: "server", failed }],
  ];

  it("asks every room, or only the channel's, about one person if named", async () => {
    const all = rooms(() => ended());
    await recheck(all.env, ["c1", "c2"], { userId: "ann" });
    expect(
      all.asked.map(({ channelId, path, userId }) => [channelId, path, userId]),
    ).toEqual([
      ["c1", "/calls/check-access", "ann"],
      ["c2", "/calls/check-access", "ann"],
    ]);

    const one = rooms(() => ended());
    await recheck(one.env, ["c1", "c2"], { channelId: "c2" });
    expect(
      one.asked.map(({ channelId, userId }) => [channelId, userId]),
    ).toEqual([["c2", undefined]]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("asks late rooms again once all have been asked, six at a time", async () => {
    const ids = channels(20);
    const { env, open, times } = rooms(({ channelId }, nth) =>
      nth === 1 && ids.indexOf(channelId) < 3 ? "silent" : ended(),
    );

    await recheck(env, ids);

    for (const id of ids.slice(0, 3)) expect(times(id)).toEqual([0, 4_000]);
    for (const id of ids.slice(3)) expect(times(id)).toHaveLength(1);
    expect(open).toEqual({ now: 0, most: 6 });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("shares the rest of the time between the late rooms", async () => {
    const ids = channels(14);
    // The last ones would answer if they got their turn.
    const { env, times } = rooms(({ channelId }, nth) =>
      nth === 2 && ids.indexOf(channelId) >= 12 ? ended() : "silent",
    );

    await recheck(env, ids);

    for (const id of ids) expect(times(id)).toHaveLength(2);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(12));
  });

  it("logs how many rooms could not be asked, once", async () => {
    const { env, times } = rooms(({ channelId }) =>
      channelId === "c1" ? "fails" : ended(),
    );

    await recheck(env, channels(2));

    expect(times("c1")).toHaveLength(2);
    expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(1));
  });

  it.each([14, 60])(
    "gives up within 20 s when %i rooms hang",
    async (count) => {
      const { env, open } = rooms(() => "silent");

      expect(await recheck(env, channels(count))).toBeLessThan(20_010);

      expect(open).toEqual({ now: 0, most: 6 });
      expect(vi.mocked(logger.error).mock.calls).toEqual(incomplete(count));
    },
  );
});
