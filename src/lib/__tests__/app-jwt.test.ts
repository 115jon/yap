import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FAILURE_COOLDOWN_MS,
  forgetAppJwt,
  getAppJwt,
  JWT_REFRESH_LEAD_MS,
  JWT_USE_MARGIN_MS,
  REFUSED_COOLDOWN_MS,
  resetAppJwtForTests,
  sendWithApiBearer,
} from "@/lib/app-jwt";
import {
  getKovaAuthUrl,
  KOVA_AUTH_PUBLISHABLE_KEY,
} from "@/lib/kova-auth-config";

const EXCHANGE_URL = `${getKovaAuthUrl()}/api/pub/apps/${encodeURIComponent(KOVA_AUTH_PUBLISHABLE_KEY)}/token`;

function minted(token: string, expiresIn = 300) {
  return Response.json({
    token,
    token_type: "Bearer",
    expires_in: expiresIn,
    expires_at: "2099-01-01T00:00:00.000Z",
  });
}

/** Kova's exchange endpoint: answers each call in turn, the last forever. */
function fakeExchange(...answers: Array<Response | Error>) {
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    calls.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    const answer = answers[Math.min(calls.length, answers.length) - 1];
    if (answer instanceof Error) throw answer;
    return answer.clone();
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
  vi.stubEnv("VITE_KOVA_JWT_EXCHANGE", "1");
  resetAppJwtForTests();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("getAppJwt", () => {
  it("exchanges the session token once and reuses the JWT", async () => {
    const kova = fakeExchange(minted("jwt-1"));

    expect(await getAppJwt("session-1")).toBe("jwt-1");
    expect(await getAppJwt("session-1")).toBe("jwt-1");

    expect(kova.calls).toEqual([
      { url: EXCHANGE_URL, authorization: "Bearer session-1" },
    ]);
  });

  it("refreshes in the background before the JWT runs out", async () => {
    const kova = fakeExchange(minted("jwt-1"), minted("jwt-2"));
    await getAppJwt("session-1");

    // Close to expiry but still usable: the held JWT is sent, a refresh starts.
    vi.advanceTimersByTime(300_000 - JWT_REFRESH_LEAD_MS + 1000);
    expect(await getAppJwt("session-1")).toBe("jwt-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(kova.calls).toHaveLength(2);

    expect(await getAppJwt("session-1")).toBe("jwt-2");
    expect(kova.calls).toHaveLength(2);
  });

  it("waits for a new exchange once the JWT is inside the margin", async () => {
    const kova = fakeExchange(minted("jwt-1"), minted("jwt-2"));
    await getAppJwt("session-1");

    vi.advanceTimersByTime(300_000 - JWT_USE_MARGIN_MS + 1000);
    expect(await getAppJwt("session-1")).toBe("jwt-2");
    expect(kova.calls).toHaveLength(2);
  });

  it("exchanges again for a different session token", async () => {
    const kova = fakeExchange(minted("jwt-a"), minted("jwt-b"));
    expect(await getAppJwt("session-a")).toBe("jwt-a");
    expect(await getAppJwt("session-b")).toBe("jwt-b");
    expect(kova.calls.map((c) => c.authorization)).toEqual([
      "Bearer session-a",
      "Bearer session-b",
    ]);
  });

  it("shares one exchange between concurrent callers", async () => {
    const kova = fakeExchange(minted("jwt-1"));
    const [a, b] = await Promise.all([
      getAppJwt("session-1"),
      getAppJwt("session-1"),
    ]);
    expect([a, b]).toEqual(["jwt-1", "jwt-1"]);
    expect(kova.calls).toHaveLength(1);
  });

  it("does not keep an exchange that finished after forgetAppJwt", async () => {
    let finish!: (response: Response) => void;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        calls.push(new Headers(init?.headers).get("authorization") ?? "");
        if (calls.length > 1) return minted("jwt-2");
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }),
    );

    const pending = getAppJwt("session-1");
    await vi.advanceTimersByTimeAsync(0);
    forgetAppJwt(); // signed out while the exchange was out
    finish(minted("jwt-stale"));
    expect(await pending).toBeNull();

    // Nothing was brought back: the next call exchanges afresh.
    expect(await getAppJwt("session-1")).toBe("jwt-2");
    expect(calls).toHaveLength(2);
  });

  it("returns null on a 401 and holds off before asking again", async () => {
    const kova = fakeExchange(
      Response.json({ error: "invalid_token" }, { status: 401 }),
      minted("jwt-1"),
    );

    expect(await getAppJwt("session-1")).toBeNull();
    expect(await getAppJwt("session-1")).toBeNull();
    expect(kova.calls).toHaveLength(1);

    vi.advanceTimersByTime(FAILURE_COOLDOWN_MS + 1);
    expect(await getAppJwt("session-1")).toBe("jwt-1");
  });

  it("holds off longer when Kova refuses the origin or the app", async () => {
    const kova = fakeExchange(
      new Response("no", { status: 403 }),
      minted("jwt-1"),
    );

    expect(await getAppJwt("session-1")).toBeNull();
    vi.advanceTimersByTime(FAILURE_COOLDOWN_MS + 1);
    expect(await getAppJwt("session-1")).toBeNull();
    expect(kova.calls).toHaveLength(1);

    vi.advanceTimersByTime(REFUSED_COOLDOWN_MS);
    expect(await getAppJwt("session-1")).toBe("jwt-1");
  });

  it("returns null when Kova cannot be reached", async () => {
    fakeExchange(new Error("offline"));
    expect(await getAppJwt("session-1")).toBeNull();
  });

  /** A browser without `AbortSignal.timeout` (before Safari 16, say). */
  function withoutAbortSignalTimeout() {
    vi.stubGlobal(
      "AbortSignal",
      new Proxy(AbortSignal, {
        get: (target, key) =>
          key === "timeout" ? undefined : target[key as keyof typeof target],
      }),
    );
  }

  it("exchanges where AbortSignal.timeout is missing (see docs/auth.md I4)", async () => {
    withoutAbortSignalTimeout();
    const kova = fakeExchange(minted("jwt-1"));

    expect(await getAppJwt("session-1")).toBe("jwt-1");
    expect(kova.calls).toHaveLength(1);
  });

  it("gives up on an exchange that never answers, where AbortSignal.timeout is missing", async () => {
    withoutAbortSignalTimeout();
    let aborted: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((_input, init) => {
        aborted = init?.signal ?? undefined;
        return new Promise<Response>(() => {});
      }),
    );

    const pending = getAppJwt("session-1");
    let settled: string | null | undefined;
    void pending.then((jwt) => {
      settled = jwt;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toBeNull();
    expect(aborted?.aborted).toBe(true);
  });
});

describe("sendWithApiBearer", () => {
  const ok = { status: 200 };

  it("sends the session token and never exchanges while off", async () => {
    vi.stubEnv("VITE_KOVA_JWT_EXCHANGE", "");
    const kova = fakeExchange(minted("jwt-1"));
    const send = vi.fn(async (_bearer: string | null) => ok);

    await sendWithApiBearer("session-1", "/api/things", send);

    expect(send).toHaveBeenCalledExactlyOnceWith("session-1");
    expect(kova.calls).toHaveLength(0);
  });

  it("sends the JWT when on", async () => {
    fakeExchange(minted("jwt-1"));
    const send = vi.fn(async (_bearer: string | null) => ok);

    await sendWithApiBearer("session-1", "/api/things", send);

    expect(send).toHaveBeenCalledExactlyOnceWith("jwt-1");
  });

  it("falls back to the session token when the exchange fails", async () => {
    fakeExchange(Response.json({ error: "invalid_token" }, { status: 401 }));
    const send = vi.fn(async (_bearer: string | null) => ok);

    await sendWithApiBearer("session-1", "/api/things", send);

    expect(send).toHaveBeenCalledExactlyOnceWith("session-1");
  });

  it("retries a 401 once with the session token and drops the JWT", async () => {
    const kova = fakeExchange(minted("jwt-1"), minted("jwt-2"));
    const send = vi.fn(async (bearer: string | null) => ({
      status: bearer === "jwt-1" ? 401 : 200,
    }));

    const response = await sendWithApiBearer("session-1", "/api/things", send);

    expect(response.status).toBe(200);
    expect(send.mock.calls.map(([bearer]) => bearer)).toEqual([
      "jwt-1",
      "session-1",
    ]);
    // The next call exchanges again rather than reusing the refused JWT.
    await sendWithApiBearer("session-1", "/api/things", async () => ok);
    expect(kova.calls).toHaveLength(2);
  });

  it("returns the session token's own 401 for the usual recovery", async () => {
    fakeExchange(minted("jwt-1"));
    const send = vi.fn(async () => ({ status: 401 }));

    const response = await sendWithApiBearer("session-1", "/api/things", send);

    expect(response.status).toBe(401);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("keeps the session token for calls the server forwards to Kova", async () => {
    const kova = fakeExchange(minted("jwt-1"));
    const send = vi.fn(async (_bearer: string | null) => ok);

    await sendWithApiBearer("session-1", "https://api.test/api/sessions", send);
    await sendWithApiBearer("session-1", "/api/account/deletion", send);

    expect(send.mock.calls.map(([bearer]) => bearer)).toEqual([
      "session-1",
      "session-1",
    ]);
    expect(kova.calls).toHaveLength(0);
  });

  it("sends nothing special without a session token", async () => {
    const kova = fakeExchange(minted("jwt-1"));
    const send = vi.fn(async (_bearer: string | null) => ok);

    await sendWithApiBearer(null, "/api/things", send);

    expect(send).toHaveBeenCalledExactlyOnceWith(null);
    expect(kova.calls).toHaveLength(0);
  });
});
