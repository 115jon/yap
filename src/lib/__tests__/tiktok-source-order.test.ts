import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchTikTokProxyLookup } from "../share-preview-proxy";
import { EXCLUDED_EMBED_HOST_NAMES, HEDGE_DELAY_MS } from "../embed-sources";
import {
  TIKTOK_FIXTURES,
  htmlResponse,
  jsonResponse,
} from "../vendor-payloads/__tests__/fixtures/tiktok";

const TT_CDN = `https://v16m-default.tiktokcdn-us.com/ba26aec88c1f8f16934642d822334cbe/${Math.floor(
  (Date.now() + 24 * 3_600_000) / 1000,
)
  .toString(16)
  .padStart(8, "0")}/video/tos/x/?a=1`;
let nextId = 7_000_000_000_000_000_000n;
const freshUrl = () =>
  `https://www.tiktok.com/@scout2015/video/${(nextId += 1n)}`;

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;

function stub(routes: {
  player?: Route;
  tnktok?: Route;
  tikwm?: Route;
  page?: Route;
}) {
  const calls: string[] = [];
  const signals: Record<string, AbortSignal | undefined> = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      const pick = (name: keyof typeof routes, route?: Route) => {
        signals[name] = init?.signal ?? undefined;
        return route ? route(url, init) : new Response("no", { status: 404 });
      };
      if (url.includes("tiktokcdn-us.com")) {
        calls.pop();
        return new Response("v", {
          status: 206,
          headers: { "content-type": "video/mp4" },
        });
      }
      if (url.includes("/player/api/v1/items"))
        return pick("player", routes.player);
      if (url.includes("tnktok.com")) return pick("tnktok", routes.tnktok);
      if (url.includes("tikwm.com/api/")) return pick("tikwm", routes.tikwm);
      if (/tiktok\.com\/@[^/]+\/(video|photo)\//.test(url))
        return pick("page", routes.page);
      return new Response("unexpected", { status: 418 });
    }),
  );
  return {
    calls,
    signals,
    has: (fragment: string) => calls.some((u) => u.includes(fragment)),
    index: (fragment: string) => calls.findIndex((u) => u.includes(fragment)),
  };
}

const tnktokGood: Route = (url) => {
  if (url.startsWith("https://d.tnktok.com")) {
    return new Response(null, { status: 302, headers: { location: TT_CDN } });
  }
  return htmlResponse(
    `<meta property="og:title" content="Scout (@scout2015)"><meta property="og:description" content="a caption">`,
  );
};
const withCdn: Route = (url, init) => tnktokGood(url, init);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("TikTok source order", () => {
  it("asks only the player API when it answers completely", async () => {
    const upstream = stub({
      player: () => jsonResponse(TIKTOK_FIXTURES.playerItems),
    });
    const lookup = await fetchTikTokProxyLookup(freshUrl());
    expect(lookup.metadata?.videoUrl).toMatch(/^https:/);
    expect(upstream.calls).toHaveLength(1);
  });

  it("goes to tnktok at once when the player API fails, and stops there", async () => {
    const upstream = stub({
      player: () => new Response("no", { status: 500 }),
      tnktok: withCdn,
    });
    const lookup = await fetchTikTokProxyLookup(freshUrl());
    expect(lookup.metadata?.videoUrl).toBe(TT_CDN);
    expect(lookup.metadata?.title).toBe("a caption");
    expect(upstream.has("tikwm")).toBe(false);
    expect(upstream.index("/player/api/")).toBeLessThan(
      upstream.index("tnktok.com"),
    );
  });

  it("starts tnktok after the hedge delay when the player API is slow, but waits for the player's cover", async () => {
    const upstream = stub({
      player: async () => {
        await new Promise((r) => setTimeout(r, HEDGE_DELAY_MS + 400));
        return jsonResponse(TIKTOK_FIXTURES.playerItems);
      },
      tnktok: withCdn,
    });
    const lookup = await fetchTikTokProxyLookup(freshUrl());
    expect(upstream.has("tnktok.com")).toBe(true);
    // tnktok has no cover, so it did not end the race and the player's
    // answer (cover, stats) is the one kept.
    expect(lookup.metadata?.coverUrl).toMatch(/^https:/);
    expect(lookup.metadata?.videoUrl).not.toBe(TT_CDN);
    expect(upstream.has("tikwm")).toBe(false);
  });

  it("falls back to tnktok's answer, without a cover, when the player API gives nothing", async () => {
    const upstream = stub({
      player: async () => {
        await new Promise((r) => setTimeout(r, HEDGE_DELAY_MS + 400));
        return new Response("no", { status: 500 });
      },
      tnktok: withCdn,
    });
    const lookup = await fetchTikTokProxyLookup(freshUrl());
    expect(lookup.metadata?.videoUrl).toBe(TT_CDN);
    expect(lookup.metadata?.coverUrl).toBeUndefined();
    expect(lookup.metadata?.media?.[0]?.thumbnailUrl).toBeUndefined();
    expect(upstream.has("tikwm")).toBe(false);
    expect(lookup.unavailable).toBe(false);
  });

  it("does not start tnktok when the player API answers inside the delay", async () => {
    const upstream = stub({
      player: async () => {
        await new Promise((r) => setTimeout(r, 100));
        return jsonResponse(TIKTOK_FIXTURES.playerItems);
      },
      tnktok: withCdn,
    });
    await fetchTikTokProxyLookup(freshUrl());
    expect(upstream.has("tnktok.com")).toBe(false);
  });

  it("falls to the page, then tikwm, when both hedged sources have nothing", async () => {
    const upstream = stub({
      player: () => new Response("no", { status: 500 }),
      tnktok: () => htmlResponse("<title>Notice</title>"),
      tikwm: () => new Response("no", { status: 404 }),
      page: () => htmlResponse(TIKTOK_FIXTURES.pageLive),
    });
    await fetchTikTokProxyLookup(freshUrl());
    expect(upstream.index("tnktok.com")).toBeGreaterThanOrEqual(0);
    expect(upstream.index("www.tiktok.com/@")).toBeGreaterThan(
      upstream.index("tnktok.com"),
    );
    expect(upstream.index("tikwm.com/api/")).toBeGreaterThan(
      upstream.index("www.tiktok.com/@"),
    );
  });

  it("asks the page even when tnktok gave a video, and its 'gone' wins over tnktok's file", async () => {
    const upstream = stub({
      player: () => new Response("no", { status: 500 }),
      tnktok: withCdn,
      page: () => htmlResponse(TIKTOK_FIXTURES.pageGone),
    });
    const lookup = await fetchTikTokProxyLookup(freshUrl());
    expect(upstream.has("www.tiktok.com/@")).toBe(true);
    expect(lookup.unavailable).toBe(true);
    expect(lookup.metadata).toBeNull();
  });

  it("keeps the page's 'restricted' verdict when tnktok supplied a video", async () => {
    stub({
      player: () => jsonResponse(TIKTOK_FIXTURES.playerNilCoreData),
      tnktok: withCdn,
      page: () => htmlResponse(TIKTOK_FIXTURES.pageContentClassified),
    });
    const lookup = await fetchTikTokProxyLookup(freshUrl());
    expect(lookup.restricted).toBe(true);
    expect(lookup.unavailable).toBe(false);
  });

  it("does not ask the page when the player API answered, tnktok or not", async () => {
    const upstream = stub({
      player: () => jsonResponse(TIKTOK_FIXTURES.playerItems),
      tnktok: withCdn,
      page: () => htmlResponse(TIKTOK_FIXTURES.pageGone),
    });
    const lookup = await fetchTikTokProxyLookup(freshUrl());
    expect(upstream.has("www.tiktok.com/@")).toBe(false);
    expect(lookup.unavailable).toBe(false);
  });

  it("tombstones a dead link on the page's word without spending a tikwm request", async () => {
    const upstream = stub({
      player: () => jsonResponse(TIKTOK_FIXTURES.playerNilCoreData),
      tnktok: () => new Response("not here", { status: 404 }),
      tikwm: () => jsonResponse({ code: -1, msg: "Url parsing is failed!" }),
      page: () => htmlResponse(TIKTOK_FIXTURES.pageGone),
    });
    const lookup = await fetchTikTokProxyLookup(freshUrl());
    expect(lookup.unavailable).toBe(true);
    expect(upstream.has("tikwm.com")).toBe(false);
  });

  it("never makes a post gone from a failing fallback: tnktok and tikwm 404s with a transient page are not a tombstone", async () => {
    stub({
      player: () => new Response("no", { status: 500 }),
      tnktok: () => new Response("not here", { status: 404 }),
      tikwm: () => new Response("no", { status: 404 }),
      page: () => new Response("busy", { status: 503 }),
    });
    const lookup = await fetchTikTokProxyLookup(freshUrl());
    expect(lookup.unavailable).toBe(false);
  });

  it("tombstones only on the page's own verdict", async () => {
    stub({
      player: () => jsonResponse(TIKTOK_FIXTURES.playerNilCoreData),
      tnktok: () => new Response("not here", { status: 404 }),
      tikwm: () => jsonResponse({ code: -1, msg: "Url parsing is failed!" }),
      page: () => htmlResponse(TIKTOK_FIXTURES.pageGone),
    });
    expect((await fetchTikTokProxyLookup(freshUrl())).unavailable).toBe(true);
  });

  it("rejects a tnktok redirect to an unlisted CDN and falls on to tikwm", async () => {
    const upstream = stub({
      player: () => new Response("no", { status: 500 }),
      tnktok: (url) =>
        url.startsWith("https://d.tnktok.com")
          ? new Response(null, {
              status: 302,
              headers: { location: "https://evil.example.com/v.mp4" },
            })
          : htmlResponse("<title>Notice</title>"),
      tikwm: () => new Response("no", { status: 404 }),
      page: () => htmlResponse(TIKTOK_FIXTURES.pageLive),
    });
    await fetchTikTokProxyLookup(freshUrl());
    expect(upstream.has("evil.example.com")).toBe(false);
    expect(upstream.has("tikwm.com/api/")).toBe(true);
  });

  it("sends tnktok only the canonical post path: no query string", async () => {
    const upstream = stub({
      player: () => new Response("no", { status: 500 }),
      tnktok: () => new Response("no", { status: 404 }),
    });
    await fetchTikTokProxyLookup(
      `${freshUrl()}?is_from_webapp=1&sender_device=pc`,
    );
    for (const url of upstream.calls.filter((u) => u.includes("tnktok.com"))) {
      expect(new URL(url).search).toBe("");
    }
  });

  it("never calls an excluded service", async () => {
    const upstream = stub({
      player: () => new Response("no", { status: 500 }),
      tnktok: () => new Response("no", { status: 404 }),
      tikwm: () => new Response("no", { status: 404 }),
      page: () => new Response("no", { status: 503 }),
    });
    await fetchTikTokProxyLookup(freshUrl());
    for (const name of EXCLUDED_EMBED_HOST_NAMES) {
      expect(upstream.has(name)).toBe(false);
    }
  });
});
