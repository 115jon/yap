import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearTurnCredentialCacheForTests,
  getCachedTurnCredentials,
  TURN_CREDENTIAL_CACHE_MS,
  TURN_LAST_GOOD_MAX_AGE_MS,
  TURN_REQUEST_TIMEOUT_MS,
  TURN_RETRY_AFTER_FAILURE_MS,
  type IceServer,
} from "../meeting-room/turn-credentials";

const log = { info: vi.fn(), warn: vi.fn() };

describe("TURN credential adapter", () => {
  beforeEach(() => clearTurnCredentialCacheForTests());

  it("returns Cloudflare STUN when credentials are not configured", async () => {
    const fetch = vi.fn();

    await expect(
      getCachedTurnCredentials({
        tokenId: "",
        tokenSecret: "",
        fetch,
        log,
      }),
    ).resolves.toEqual([{ urls: ["stun:stun.cloudflare.com:3478"] }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requests TURN credentials and filters the response to two reliable servers", async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        iceServers: [
          {
            urls: [
              "turn:one.example:3478?transport=udp",
              "turn:one.example:443?transport=tcp",
              "turn:one.example:80?transport=tcp",
            ],
            username: "user-1",
            credential: "credential-1",
          },
          {
            urls: ["stun:two.example:3478"],
            username: "user-2",
            credential: "credential-2",
          },
          { urls: ["turn:three.example:3478?transport=udp"] },
        ],
      }),
    );

    await expect(
      getCachedTurnCredentials({
        tokenId: "turn-key",
        tokenSecret: "turn-secret",
        fetch,
        log,
      }),
    ).resolves.toEqual([
      {
        urls: [
          "turn:one.example:3478?transport=udp",
          "turn:one.example:443?transport=tcp",
        ],
        username: "user-1",
        credential: "credential-1",
      },
      {
        urls: ["stun:two.example:3478"],
        username: "user-2",
        credential: "credential-2",
      },
    ]);
    expect(fetch).toHaveBeenCalledWith(
      "https://rtc.live.cloudflare.com/v1/turn/keys/turn-key/credentials/generate-ice-servers",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer turn-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl: 48 * 60 * 60 }),
        signal: expect.any(AbortSignal),
      },
    );
  });

  it.each([
    ["HTTP failure", async () => new Response("failed", { status: 503 })],
    ["empty response", async () => Response.json({ iceServers: [] })],
    ["malformed response", async () => Response.json({ iceServers: "nope" })],
    [
      "network failure",
      async () => {
        throw new Error("offline");
      },
    ],
  ])("falls back to STUN on %s", async (_name, implementation) => {
    await expect(
      getCachedTurnCredentials({
        tokenId: "turn-key",
        tokenSecret: "turn-secret",
        fetch: vi.fn(implementation),
        log,
      }),
    ).resolves.toEqual([{ urls: ["stun:stun.cloudflare.com:3478"] }]);
  });
});

describe("cached TURN credentials", () => {
  const STUN = [{ urls: ["stun:stun.cloudflare.com:3478"] }];
  const turnResponse = (username: string) =>
    Response.json({
      iceServers: [
        {
          urls: ["turn:one.example:3478?transport=udp"],
          username,
          credential: "credential",
        },
      ],
    });
  const input = (fetch: typeof globalThis.fetch) => ({
    tokenId: "turn-key",
    tokenSecret: "turn-secret",
    fetch,
    log,
  });
  const failure = async () => new Response("no", { status: 503 });
  const never = () => new Promise<Response>(() => {});
  /** A response whose headers arrive and whose body never does. */
  const headersOnly = async () =>
    new Response(new ReadableStream(), {
      headers: { "Content-Type": "application/json" },
    });
  const name = (servers: IceServer[] | undefined) => servers?.[0]?.username;
  /** What `promise` has resolved to so far: no waiting on one that hangs. */
  function soFar<T>(promise: Promise<T>) {
    let value: T | undefined;
    void promise.then((resolved) => (value = resolved));
    return () => value;
  }
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const warnings = () => log.warn.mock.calls.map(([line]) => String(line));

  beforeEach(() => {
    clearTurnCredentialCacheForTests();
    log.warn.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("lets two joins at once both ask, and a later one reuse the set", async () => {
    const fetch = vi.fn(async () => turnResponse("user-1"));
    const [first, second] = await Promise.all([
      getCachedTurnCredentials(input(fetch)),
      getCachedTurnCredentials(input(fetch)),
    ]);
    await pass(1_000);
    const later = await getCachedTurnCredentials(input(fetch));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(name(first)).toBe("user-1");
    expect(second).toEqual(first);
    expect(later).toEqual(first);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("asks again once the set is an hour old", async () => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(async () => turnResponse("user-1"))
      .mockImplementationOnce(async () => turnResponse("user-2"));
    await getCachedTurnCredentials(input(fetch));
    await pass(TURN_CREDENTIAL_CACHE_MS - 1);
    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-1");
    await pass(1);
    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-2");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("gives an unanswered request up, tries once more, then serves STUN", async () => {
    const signals: AbortSignal[] = [];
    const fetch = vi.fn((_url: unknown, init?: RequestInit) => {
      signals.push(init!.signal!);
      return never();
    });
    const result = soFar(getCachedTurnCredentials(input(fetch)));

    await pass(TURN_REQUEST_TIMEOUT_MS - 1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);
    await pass(1);
    expect(signals[0]?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    await pass(TURN_REQUEST_TIMEOUT_MS);

    expect(result()).toEqual(STUN);
    expect(signals[1]?.aborted).toBe(true);
    expect(warnings()).toEqual([
      "TURN credential request reached the 1500 ms limit",
      "TURN credential request reached the 1500 ms limit",
      "Serving STUN only: no TURN credentials",
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("holds the limit while the body is read", async () => {
    const signals: AbortSignal[] = [];
    const fetch = vi.fn((_url: unknown, init?: RequestInit) => {
      signals.push(init!.signal!);
      return headersOnly();
    });
    const result = soFar(getCachedTurnCredentials(input(fetch)));

    await pass(2 * TURN_REQUEST_TIMEOUT_MS);

    expect(result()).toEqual(STUN);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
  });

  it("uses the second try when the first fails and nothing is kept", async () => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(failure)
      .mockImplementationOnce(async () => turnResponse("user-1"));
    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-1");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not keep the STUN fallback after a failure", async () => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(failure)
      .mockImplementationOnce(failure)
      .mockImplementationOnce(async () => turnResponse("user-1"));
    expect(await getCachedTurnCredentials(input(fetch))).toEqual(STUN);
    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-1");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("makes no request and no warning when TURN is not configured", async () => {
    const fetch = vi.fn();
    expect(
      await getCachedTurnCredentials({ ...input(fetch), tokenSecret: "" }),
    ).toEqual(STUN);
    expect(fetch).not.toHaveBeenCalled();
    expect(warnings()).toEqual([]);
  });

  it("does not wait on a request whose owner is gone", async () => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(never)
      .mockImplementation(async () => turnResponse("user-2"));
    const owner = soFar(getCachedTurnCredentials(input(fetch)));
    await pass(10);
    // Answered with no time passing: it asked for itself.
    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-2");

    // The first gives up later, and the set the other got stays.
    await pass(TURN_REQUEST_TIMEOUT_MS);
    expect(name(owner())).toBe("user-2");
    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-2");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("serves the last good set when a new one fails, without a second try", async () => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(async () => turnResponse("user-1"))
      .mockImplementation(failure);
    await getCachedTurnCredentials(input(fetch));
    await pass(TURN_CREDENTIAL_CACHE_MS);

    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-1");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(warnings()).toEqual([
      "TURN credential request answered 503",
      "Serving the last good TURN credentials, age 3600 s",
    ]);
  });

  it("warns with the status of a refused request and drops its body", async () => {
    // A cancel that fails must not fail the join.
    const cancel = vi.fn(() => Promise.reject(new Error("cancel failed")));
    const fetch = vi
      .fn()
      .mockImplementationOnce(async () => turnResponse("user-1"))
      .mockImplementation(
        async () =>
          new Response(new ReadableStream({ cancel }), { status: 401 }),
      );
    await getCachedTurnCredentials(input(fetch));
    await pass(TURN_CREDENTIAL_CACHE_MS);

    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-1");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(warnings()).toEqual([
      "TURN credential request answered 401",
      "Serving the last good TURN credentials, age 3600 s",
    ]);
  });

  it("serves the last good set for 30 s after a failure, then asks again", async () => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(async () => turnResponse("user-1"))
      .mockImplementationOnce(failure)
      .mockImplementation(async () => turnResponse("user-2"));
    await getCachedTurnCredentials(input(fetch));
    await pass(TURN_CREDENTIAL_CACHE_MS);
    await getCachedTurnCredentials(input(fetch));

    await pass(TURN_RETRY_AFTER_FAILURE_MS - 1);
    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-1");
    expect(fetch).toHaveBeenCalledTimes(2);
    await pass(1);
    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-2");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("hands the last good set out up to 24 h old and no older", async () => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(async () => turnResponse("user-1"))
      .mockImplementation(failure);
    await getCachedTurnCredentials(input(fetch));
    await pass(TURN_LAST_GOOD_MAX_AGE_MS);
    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("user-1");

    // Within the 30 s, but too old now: asked for, and STUN.
    await pass(1);
    expect(await getCachedTurnCredentials(input(fetch))).toEqual(STUN);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("counts the age when the set is handed out, not when the join began", async () => {
    const fetch = vi
      .fn()
      .mockImplementationOnce(async () => turnResponse("user-1"))
      .mockImplementation(never);
    await getCachedTurnCredentials(input(fetch));
    await pass(TURN_LAST_GOOD_MAX_AGE_MS - 1_000);
    const result = soFar(getCachedTurnCredentials(input(fetch)));

    await pass(2 * TURN_REQUEST_TIMEOUT_MS);

    expect(result()).toEqual(STUN);
  });

  it("does not let an older answer arriving late replace a newer one", async () => {
    let answerOld!: (response: Response) => void;
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        () => new Promise<Response>((resolve) => (answerOld = resolve)),
      )
      .mockImplementation(async () => turnResponse("new"));
    const old = getCachedTurnCredentials(input(fetch));
    await pass(10);
    await getCachedTurnCredentials(input(fetch));
    answerOld(turnResponse("old"));

    expect(name(await old)).toBe("old");
    expect(name(await getCachedTurnCredentials(input(fetch)))).toBe("new");
  });
});

describe("TURN servers in the meeting room", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not wait on another join's unanswered request", async () => {
    clearTurnCredentialCacheForTests();
    const fetch = vi
      .fn()
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
      .mockImplementation(async () =>
        Response.json({
          iceServers: [
            {
              urls: ["turn:one.example:3478?transport=udp"],
              username: "room-user",
              credential: "credential",
            },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const room = env.MEETING_ROOM.get(
      env.MEETING_ROOM.idFromName(crypto.randomUUID()),
    );

    const names = await runInDurableObject(room, async (instance) => {
      const live = instance as unknown as {
        env: Record<string, unknown>;
        generateTurnCredentials(): Promise<IceServer[]>;
      };
      live.env = {
        ...live.env,
        TURN_TOKEN_ID: "room-turn-key",
        TURN_TOKEN_SECRET: "room-turn-secret",
      };
      const stuck = live.generateTurnCredentials();
      const other = await live.generateTurnCredentials();
      // The stuck one ends at its limit, with the set the other got.
      return [other[0]?.username, (await stuck)[0]?.username];
    });

    expect(names).toEqual(["room-user", "room-user"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
