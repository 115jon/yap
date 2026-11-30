import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RedirectRefusedError,
  fetchFollowingAllowlist,
  hedged,
  hopRefusal,
  resolveMediaRedirect,
} from "../embed-fallback-fetch";
import {
  EMBED_SOURCE_HOSTS,
  INSTAGRAM_MEDIA_HOSTS,
  TIKTOK_MEDIA_HOSTS,
} from "../embed-sources";
import { TooManyRedirectsError } from "../url-guard";

const CDN = "https://scontent.cdninstagram.com/v/a.jpg?oe=6B11035D";

function redirect(to: string, status = 302): Response {
  return new Response(null, { status, headers: { location: to } });
}

function media(type: string, status = 200): Response {
  return new Response("x", { status, headers: { "content-type": type } });
}

const baseOptions = {
  provider: "kkinstagram:test",
  serviceHosts: [EMBED_SOURCE_HOSTS.kkinstagram],
  redirectPolicy: INSTAGRAM_MEDIA_HOSTS,
  headers: { Accept: "image/*,video/*" },
  timeoutMs: 1000,
};

let calls: string[];
let responder: (url: string) => Response | Promise<Response>;

beforeEach(() => {
  calls = [];
  responder = () => media("image/jpeg");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push(url);
      return responder(url);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("hopRefusal", () => {
  const allowAll = { allow: () => true };
  it.each([
    ["http://scontent.cdninstagram.com/a.jpg", "scheme"],
    ["https://user:pw@scontent.cdninstagram.com/a.jpg", "credentials"],
    ["https://user@scontent.cdninstagram.com/a.jpg", "credentials"],
    ["https://scontent.cdninstagram.com:8443/a.jpg", "port"],
    ["https://vxinstagram.com/p/x", "excluded-host"],
    ["https://d.kirkstagram.com/p/x", "excluded-host"],
    ["https://127.0.0.1/a.jpg", "private-address"],
    ["https://10.0.0.5/a.jpg", "private-address"],
    ["https://[::1]/a.jpg", "private-address"],
    ["https://169.254.169.254/latest", "private-address"],
    ["not a url", "invalid-url"],
  ])("refuses %s", (url, reason) => {
    expect(hopRefusal(url, allowAll)).toBe(reason);
  });

  it("refuses a host the allow predicate rejects", () => {
    expect(
      hopRefusal("https://evil-fbcdn.net/a.jpg", { allow: () => false }),
    ).toBe("not-allowlisted");
  });

  it("accepts a plain https URL on an allowed host", () => {
    expect(hopRefusal(CDN, allowAll)).toBeNull();
  });
});

describe("fetchFollowingAllowlist", () => {
  it("follows a redirect to an allowlisted CDN and sends no cookies", async () => {
    responder = (url) =>
      url.startsWith("https://kkinstagram.com")
        ? redirect(CDN)
        : media("image/jpeg");
    const result = await fetchFollowingAllowlist(
      "https://kkinstagram.com/p/ABC/",
      baseOptions,
    );
    expect(result.finalUrl).toBe(CDN);
    expect(result.hops).toEqual(["https://kkinstagram.com/p/ABC/", CDN]);
    const init = vi.mocked(fetch).mock.calls[0][1];
    const headers = new Headers(init?.headers);
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("authorization")).toBeNull();
  });

  it.each([
    "https://evil-fbcdn.net/a.jpg",
    "https://fbcdn.net.evil.com/a.jpg",
    "https://user@scontent.cdninstagram.com/a.jpg",
    "https://scontent.cdninstagram.com:444/a.jpg",
    "http://scontent.cdninstagram.com/a.jpg",
    "https://127.0.0.1/a.jpg",
    "https://169.254.169.254/",
    "https://vxinstagram.com/p/x",
  ])("refuses a redirect to %s without requesting it", async (target) => {
    responder = () => redirect(target);
    await expect(
      fetchFollowingAllowlist("https://kkinstagram.com/p/ABC/", baseOptions),
    ).rejects.toBeInstanceOf(RedirectRefusedError);
    expect(calls).toEqual(["https://kkinstagram.com/p/ABC/"]);
  });

  it("refuses a service redirecting back to a non-service, non-CDN host", async () => {
    responder = () => redirect("https://example.com/ad");
    await expect(
      fetchFollowingAllowlist("https://kkinstagram.com/p/ABC/", baseOptions),
    ).rejects.toMatchObject({ reason: "not-allowlisted" });
  });

  it("detects a redirect loop", async () => {
    responder = (url) =>
      url === "https://kkinstagram.com/a"
        ? redirect("https://kkinstagram.com/b")
        : redirect("https://kkinstagram.com/a");
    await expect(
      fetchFollowingAllowlist("https://kkinstagram.com/a", baseOptions),
    ).rejects.toMatchObject({ reason: "loop" });
  });

  it("stops after the hop cap", async () => {
    let n = 0;
    responder = () =>
      redirect(`https://scontent.cdninstagram.com/${(n += 1)}.jpg`);
    await expect(
      fetchFollowingAllowlist("https://kkinstagram.com/a", baseOptions),
    ).rejects.toBeInstanceOf(TooManyRedirectsError);
    expect(calls.length).toBe(4);
  });

  it("refuses to start on a host that is not the service", async () => {
    await expect(
      fetchFollowingAllowlist(
        "https://scontent.cdninstagram.com/a.jpg",
        baseOptions,
      ),
    ).rejects.toMatchObject({ reason: "not-allowlisted" });
    expect(calls).toEqual([]);
  });
});

describe("one deadline for the whole chain", () => {
  /** A fetch that answers after `ms` and fails when its signal aborts. */
  function slowFetch(ms: number, answer: (url: string) => Response) {
    vi.mocked(fetch).mockImplementation(
      (input, init) =>
        new Promise((resolve, reject) => {
          const url = typeof input === "string" ? input : input.toString();
          const timer = setTimeout(() => resolve(answer(url)), ms);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("aborted", "TimeoutError"));
          });
        }),
    );
  }

  it("fails when the hops together outlast timeoutMs, though each is quicker", async () => {
    let n = 0;
    slowFetch(80, () =>
      redirect(`https://scontent.cdninstagram.com/${(n += 1)}.jpg`),
    );
    await expect(
      fetchFollowingAllowlist("https://kkinstagram.com/a", {
        ...baseOptions,
        provider: "kkinstagram:deadline-hops",
        timeoutMs: 150,
        maxRedirects: 5,
      }),
    ).rejects.toThrow();
    expect(calls.length).toBeLessThanOrEqual(2);
  });

  it("still holds while the caller reads the body it was handed", async () => {
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const signal = init?.signal;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener("abort", () =>
            controller.error(new DOMException("aborted", "TimeoutError")),
          );
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });
    const { response } = await fetchFollowingAllowlist(
      "https://kkinstagram.com/p/A/",
      {
        ...baseOptions,
        provider: "kkinstagram:deadline-body",
        timeoutMs: 100,
      },
    );
    await expect(response.text()).rejects.toThrow();
  });

  it("is cut short by the caller's signal too", async () => {
    slowFetch(500, () => media("image/jpeg"));
    const controller = new AbortController();
    const pending = fetchFollowingAllowlist("https://kkinstagram.com/p/A/", {
      ...baseOptions,
      provider: "kkinstagram:deadline-caller",
      timeoutMs: 5_000,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toThrow();
  });

  it("counts the deadline passing as a failure of the service, not a hedge abort", async () => {
    const options = {
      ...baseOptions,
      provider: "kkinstagram:deadline-circuit",
      timeoutMs: 20,
    };
    slowFetch(500, () => media("image/jpeg"));
    for (let i = 0; i < 8; i += 1) {
      await fetchFollowingAllowlist(
        "https://kkinstagram.com/p/A/",
        options,
      ).catch(() => undefined);
    }
    const before = vi.mocked(fetch).mock.calls.length;
    await fetchFollowingAllowlist(
      "https://kkinstagram.com/p/A/",
      options,
    ).catch(() => undefined);
    expect(vi.mocked(fetch).mock.calls.length).toBe(before);
  });
});

describe("resolveMediaRedirect", () => {
  const options = { ...baseOptions, mediaPolicy: INSTAGRAM_MEDIA_HOSTS };

  it("returns the CDN URL with its kind and signed expiry", async () => {
    responder = (url) =>
      url.startsWith("https://kkinstagram.com")
        ? redirect(CDN)
        : media("video/mp4; codecs=avc1", 206);
    const found = await resolveMediaRedirect(
      "https://kkinstagram.com/p/A/",
      options,
    );
    expect(found).toEqual({
      url: CDN,
      kind: "video",
      contentType: "video/mp4",
      expiresAtMs: 0x6b11035d * 1000,
    });
    const rangeHeader = new Headers(
      vi.mocked(fetch).mock.calls[1][1]?.headers,
    ).get("range");
    expect(rangeHeader).toBe("bytes=0-1023");
  });

  it.each([
    "text/html",
    "application/json",
    "image/svg+xml",
    "",
    "application/octet-stream",
  ])("rejects content-type %j", async (type) => {
    responder = (url) =>
      url.startsWith("https://kkinstagram.com") ? redirect(CDN) : media(type);
    expect(
      await resolveMediaRedirect("https://kkinstagram.com/p/A/", options),
    ).toBeNull();
  });

  it("rejects an error status on the CDN", async () => {
    responder = (url) =>
      url.startsWith("https://kkinstagram.com")
        ? redirect(CDN)
        : media("image/jpeg", 403);
    expect(
      await resolveMediaRedirect("https://kkinstagram.com/p/A/", options),
    ).toBeNull();
  });

  it("is not media when the service answers 200 itself (an ad or notice page)", async () => {
    responder = () => media("image/png");
    expect(
      await resolveMediaRedirect("https://kkinstagram.com/p/A/", options),
    ).toBeNull();
  });

  it("uses the TikTok policy's exact names only", async () => {
    const tiktok = {
      ...baseOptions,
      serviceHosts: [EMBED_SOURCE_HOSTS.tnktokMedia],
      mediaPolicy: TIKTOK_MEDIA_HOSTS,
    };
    responder = (url) =>
      url.startsWith("https://d.tnktok.com")
        ? redirect("https://evil-tiktokcdn-us.com/v.mp4")
        : media("video/mp4");
    await expect(
      resolveMediaRedirect("https://d.tnktok.com/@u/video/1", tiktok),
    ).rejects.toBeInstanceOf(RedirectRefusedError);
    responder = (url) =>
      url.startsWith("https://d.tnktok.com")
        ? redirect("https://v16m-default.tiktokcdn-us.com/v.mp4")
        : media("video/mp4");
    expect(
      (await resolveMediaRedirect("https://d.tnktok.com/@u/video/1", tiktok))
        ?.kind,
    ).toBe("video");
  });
});

describe("circuit breaker", () => {
  it("opens the service circuit after a 429 and stops calling it", async () => {
    const options = { ...baseOptions, provider: "kkinstagram:breaker-test" };
    responder = () => new Response("slow down", { status: 429 });
    await fetchFollowingAllowlist(
      "https://kkinstagram.com/p/A/",
      options,
    ).catch(() => undefined);
    const before = calls.length;
    await expect(
      fetchFollowingAllowlist("https://kkinstagram.com/p/A/", options),
    ).rejects.toThrow();
    expect(calls.length).toBe(before);
  });

  it("does not count an aborted hedge loser as a failure", async () => {
    const options = { ...baseOptions, provider: "kkinstagram:abort-test" };
    vi.mocked(fetch).mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    for (let i = 0; i < 8; i += 1) {
      const controller = new AbortController();
      const pending = fetchFollowingAllowlist("https://kkinstagram.com/p/A/", {
        ...options,
        signal: controller.signal,
      });
      controller.abort();
      await expect(pending).rejects.toThrow();
    }
    vi.mocked(fetch).mockImplementation(async () => media("image/jpeg"));
    const ok = await fetchFollowingAllowlist(
      "https://kkinstagram.com/p/A/",
      options,
    );
    expect(ok.response.status).toBe(200);
  });
});

describe("hedged", () => {
  const complete = (v: string) => v === "full";

  it("returns the first source when it answers within the delay, never starting the second", async () => {
    vi.useFakeTimers();
    const second = vi.fn(async () => "full");
    const pending = hedged(
      [
        { name: "a", run: async () => "full" },
        { name: "b", run: second },
      ],
      { delayMs: 700, isComplete: complete },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect((await pending).winner?.name).toBe("a");
    await vi.advanceTimersByTimeAsync(2000);
    expect(second).not.toHaveBeenCalled();
  });

  it("starts the second after the delay and lets it win, aborting the slow first", async () => {
    vi.useFakeTimers();
    let firstSignal: AbortSignal | undefined;
    const pending = hedged(
      [
        {
          name: "slow",
          run: (signal) => {
            firstSignal = signal;
            return new Promise<string>(() => {});
          },
        },
        { name: "fast", run: async () => "full" },
      ],
      { delayMs: 700, isComplete: complete },
    );
    await vi.advanceTimersByTimeAsync(699);
    expect(firstSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.winner?.name).toBe("fast");
    expect(firstSignal?.aborted).toBe(true);
  });

  it("lets the first win when it lands after the second started, aborting the second", async () => {
    vi.useFakeTimers();
    let secondSignal: AbortSignal | undefined;
    const pending = hedged(
      [
        {
          name: "first",
          run: () =>
            new Promise<string>((r) => setTimeout(() => r("full"), 900)),
        },
        {
          name: "second",
          run: (signal) => {
            secondSignal = signal;
            return new Promise<string>(() => {});
          },
        },
      ],
      { delayMs: 700, isComplete: complete },
    );
    await vi.advanceTimersByTimeAsync(900);
    const result = await pending;
    expect(result.winner?.name).toBe("first");
    expect(secondSignal?.aborted).toBe(true);
  });

  it("starts the second at once when the first fails or answers incompletely", async () => {
    vi.useFakeTimers();
    const failed = hedged(
      [
        { name: "a", run: async () => Promise.reject(new Error("down")) },
        { name: "b", run: async () => "full" },
      ],
      { delayMs: 700, isComplete: complete },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect((await failed).winner?.name).toBe("b");

    const partial = hedged(
      [
        { name: "a", run: async () => "partial" },
        { name: "b", run: async () => "full" },
      ],
      { delayMs: 700, isComplete: complete },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect((await partial).winner?.name).toBe("b");
  });

  it("settles without a winner when nothing is complete, keeping every answer", async () => {
    const result = await hedged(
      [
        { name: "a", run: async () => "partial" },
        { name: "b", run: async () => Promise.reject(new Error("down")) },
      ],
      { delayMs: 5, isComplete: complete },
    );
    expect(result.winner).toBeUndefined();
    expect(result.settled.map((s) => s.name)).toEqual(["a", "b"]);
    expect(result.settled[0].value).toBe("partial");
    expect(result.settled[1].error).toBeInstanceOf(Error);
  });

  it("aborts everything when the caller aborts", async () => {
    const parent = new AbortController();
    let seen: AbortSignal | undefined;
    const pending = hedged(
      [
        {
          name: "a",
          run: (signal) => {
            seen = signal;
            return new Promise<string>((_r, reject) =>
              signal.addEventListener("abort", () =>
                reject(new Error("aborted")),
              ),
            );
          },
        },
      ],
      { delayMs: 700, isComplete: complete, signal: parent.signal },
    );
    parent.abort();
    const result = await pending;
    expect(seen?.aborted).toBe(true);
    expect(result.winner).toBeUndefined();
  });

  it("handles a source that throws synchronously and an empty list", async () => {
    const result = await hedged(
      [
        {
          name: "a",
          run: () => {
            throw new Error("sync");
          },
        },
        { name: "b", run: async () => "full" },
      ],
      { delayMs: 700, isComplete: complete },
    );
    expect(result.winner?.name).toBe("b");
    expect(
      (await hedged([], { delayMs: 1, isComplete: complete })).winner,
    ).toBeUndefined();
  });

  it("takes a usable answer once the grace passed without a complete one", async () => {
    let stalled: AbortSignal | undefined;
    const result = await hedged(
      [
        {
          name: "slow",
          run: (signal) => {
            stalled = signal;
            return new Promise<string>(() => {});
          },
        },
        { name: "partial", run: async () => "half" },
      ],
      {
        delayMs: 1,
        isComplete: complete,
        isUsable: (value) => value === "half",
        graceMs: 5,
      },
    );
    expect(result.winner?.name).toBe("partial");
    expect(stalled?.aborted).toBe(true);
  });
});
