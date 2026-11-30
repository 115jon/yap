import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";

vi.mock("@/lib/cache", () => ({
  cacheGet: vi.fn(async () => null),
  cacheSet: vi.fn(async () => {}),
}));
vi.mock("@/lib/share-preview-proxy", () => ({
  fetchInstagramOEmbedMetadata: vi.fn(async () => ({
    mediaId: "4024683550010689253_25025320",
  })),
}));

import {
  getInstagramMetadataCacheTtl,
  resolveInstagramVideoMetadata,
  type InstagramVideoResult,
} from "../instagram-video-resolver";
import { INSTAGRAM_SIGNED_LIFETIME_MS } from "../embed-sources";
import { cacheSet } from "@/lib/cache";

const workerEnv = env as unknown as Record<string, unknown>;
const REEL_URL = "https://www.instagram.com/reel/DfajF1zvsbl/";
const KK_MEDIA = "https://scontent.cdninstagram.com/o1/v/kk.mp4?oe=6B11035D";

const fixture = (name: string) =>
  readFileSync(
    new URL(`./fixtures/instagram/${name}`, import.meta.url),
    "utf8",
  );
const html = (body: string) =>
  new Response(body, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });

function stubFetch(route: (url: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      return route(url);
    }),
  );
  return calls;
}

beforeEach(() => {
  delete workerEnv.INSTAGRAM_SESSIONID;
  delete workerEnv.INSTAGRAM_CSRFTOKEN;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete workerEnv.INSTAGRAM_SESSIONID;
  delete workerEnv.INSTAGRAM_CSRFTOKEN;
});

const withheld = () => html(fixture("embed-reel-copyright-blocked.html"));

describe("Instagram source order", () => {
  it("asks kkinstagram when the embed page has no playable video, and uses its media", async () => {
    const calls = stubFetch((url) => {
      if (url.includes("/embed/captioned/")) return withheld();
      if (url === "https://kkinstagram.com/reel/DfajF1zvsbl/") {
        return new Response(null, {
          status: 302,
          headers: { location: KK_MEDIA },
        });
      }
      if (url === KK_MEDIA) {
        return new Response("v", {
          status: 206,
          headers: { "content-type": "video/mp4" },
        });
      }
      return new Response("unexpected", { status: 500 });
    });
    const result = await resolveInstagramVideoMetadata(REEL_URL, {
      bypassCache: true,
    });
    expect(calls[0]).toContain("/embed/captioned/");
    expect(calls[1]).toBe("https://kkinstagram.com/reel/DfajF1zvsbl/");
    expect(result?.videoUrl).toBe(KK_MEDIA);
    // The embed page still supplies the author.
    expect(result?.authorName).toBe("instagram");
  });

  it("does not ask kkinstagram when the embed page already plays", async () => {
    const calls = stubFetch((url) =>
      url.includes("/embed/captioned/")
        ? html(fixture("embed-instagram-reel.html"))
        : new Response("unexpected", { status: 500 }),
    );
    await resolveInstagramVideoMetadata(REEL_URL, { bypassCache: true });
    expect(calls.some((u) => u.includes("kkinstagram"))).toBe(false);
  });

  it("works with every INSTAGRAM_* secret unset: no session or API request is made", async () => {
    const calls = stubFetch((url) =>
      url.includes("/embed/captioned/")
        ? withheld()
        : new Response("no", { status: 404 }),
    );
    const result = await resolveInstagramVideoMetadata(REEL_URL, {
      bypassCache: true,
    });
    expect(result?.authorName).toBe("instagram");
    expect(calls.some((u) => u.includes("i.instagram.com"))).toBe(false);
  });

  it("asks the session last, after kkinstagram came up empty", async () => {
    workerEnv.INSTAGRAM_SESSIONID = "sessionid";
    workerEnv.INSTAGRAM_CSRFTOKEN = "csrftoken";
    const calls = stubFetch((url) => {
      if (url.includes("/embed/captioned/")) return withheld();
      if (url.startsWith("https://i.instagram.com/api/v1/media/")) {
        return Response.json({ items: [] });
      }
      return new Response("no", { status: 404 });
    });
    await resolveInstagramVideoMetadata(REEL_URL, { bypassCache: true }).catch(
      () => undefined,
    );
    const kk = calls.findIndex((u) => u.includes("kkinstagram.com"));
    const session = calls.findIndex((u) => u.includes("i.instagram.com"));
    expect(kk).toBeGreaterThan(0);
    expect(session).toBeGreaterThan(kk);
  });

  it("never sends the session cookie to kkinstagram", async () => {
    workerEnv.INSTAGRAM_SESSIONID = "sessionid-secret";
    workerEnv.INSTAGRAM_CSRFTOKEN = "csrf-secret";
    const seen: Array<{ url: string; headers: Headers }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        seen.push({ url, headers: new Headers(init?.headers) });
        return url.includes("/embed/captioned/")
          ? withheld()
          : new Response("no", { status: 404 });
      }),
    );
    await resolveInstagramVideoMetadata(REEL_URL, { bypassCache: true }).catch(
      () => undefined,
    );
    for (const { url, headers } of seen.filter((s) =>
      s.url.includes("kkinstagram"),
    )) {
      expect(headers.get("cookie")).toBeNull();
      expect(headers.get("x-csrftoken")).toBeNull();
      expect(new URL(url).search).toBe("");
    }
  });

  it("ignores kkinstagram when it redirects off Instagram's CDN", async () => {
    stubFetch((url) => {
      if (url.includes("/embed/captioned/")) return withheld();
      if (url.startsWith("https://kkinstagram.com")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://evil-fbcdn.net/v.mp4" },
        });
      }
      return new Response("no", { status: 404 });
    });
    const result = await resolveInstagramVideoMetadata(REEL_URL, {
      bypassCache: true,
    });
    expect(result?.videoUrl).toBeNull();
  });

  it("ignores kkinstagram's HTML notice page", async () => {
    stubFetch((url) => {
      if (url.includes("/embed/captioned/")) return withheld();
      if (url.startsWith("https://kkinstagram.com"))
        return html("<title>Notice</title>");
      return new Response("no", { status: 404 });
    });
    const result = await resolveInstagramVideoMetadata(REEL_URL, {
      bypassCache: true,
    });
    expect(result?.videoUrl).toBeNull();
  });

  it("does not take a login wall's title as the post", async () => {
    stubFetch((url) => {
      if (url.includes("/embed/captioned/")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://www.instagram.com/accounts/login/" },
        });
      }
      if (url === REEL_URL) {
        return html(
          `<html><head><meta property="og:title" content="Login • Instagram"><meta property="og:description" content="Log in to see more"></head></html>`,
        );
      }
      return new Response("no", { status: 404 });
    });
    const result = await resolveInstagramVideoMetadata(REEL_URL, {
      bypassCache: true,
    }).catch(() => null);
    expect(result?.title ?? null).not.toBe("Login • Instagram");
  });
});

describe("a removed post", () => {
  it("does not ask kkinstagram once the embed page says the post is removed", async () => {
    const calls = stubFetch((url) => {
      if (url.includes("/embed/captioned/")) {
        return html(fixture("embed-removed.html"));
      }
      if (url.startsWith("https://kkinstagram.com/")) {
        return new Response(null, {
          status: 302,
          headers: { location: KK_MEDIA },
        });
      }
      if (url === KK_MEDIA) {
        return new Response("v", {
          status: 206,
          headers: { "content-type": "video/mp4" },
        });
      }
      return new Response("no", { status: 404 });
    });
    const result = await resolveInstagramVideoMetadata(REEL_URL, {
      bypassCache: true,
    }).catch(() => null);
    expect(calls.some((u) => u.includes("kkinstagram"))).toBe(false);
    expect(result?.videoUrl ?? null).toBeNull();
  });
});

describe("kkinstagram's file standing alone", () => {
  const kkRoute = (url: string) => {
    if (url.includes("/embed/captioned/"))
      return new Response("no", { status: 404 });
    return (
      kkAnswers(KK_MEDIA, "video/mp4")(url) ??
      new Response("no", { status: 404 })
    );
  };

  it("is marked as coming from kk alone when no Instagram page described the post", async () => {
    stubFetch(kkRoute);
    const result = await resolveInstagramVideoMetadata(REEL_URL, {
      bypassCache: true,
    });
    expect(result?.videoUrl).toBe(KK_MEDIA);
    expect(result?.mediaFromKkOnly).toBe(true);
  });

  it("is not marked when the embed page described the post and kk only filled its video", async () => {
    stubFetch((url) =>
      url.includes("/embed/captioned/")
        ? withheld()
        : (kkAnswers(KK_MEDIA, "video/mp4")(url) ??
          new Response("no", { status: 404 })),
    );
    const result = await resolveInstagramVideoMetadata(REEL_URL, {
      bypassCache: true,
    });
    expect(result?.videoUrl).toBe(KK_MEDIA);
    expect(result?.authorName).toBe("instagram");
    expect(result?.mediaFromKkOnly).toBeUndefined();
  });

  it("does not ask kk for a photo the embed page already showed, even without its author", async () => {
    const context = {
      gql_data: {
        shortcode_media: {
          is_video: false,
          display_url: `${CDN}/photo.jpg`,
        },
      },
    };
    const calls = stubFetch((url) =>
      url.includes("/embed/captioned/")
        ? html(
            `<html><body>"contextJSON":${JSON.stringify(JSON.stringify(context))}</body></html>`,
          )
        : new Response("no", { status: 404 }),
    );
    const result = await resolveInstagramVideoMetadata(POST_URL, {
      bypassCache: true,
    });
    expect(result?.thumbnailUrl).toBe(`${CDN}/photo.jpg`);
    expect(calls.some((u) => u.includes("kkinstagram"))).toBe(false);
  });
});

describe("cache writes below KV's minimum lifetime", () => {
  const hex = (ms: number) =>
    Math.floor(ms / 1000)
      .toString(16)
      .toUpperCase();

  async function resolveExpiringIn(ms: number) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T00:00:00Z"));
    vi.mocked(cacheSet).mockClear();
    const file = `${CDN}/o1/v/kk.mp4?oe=${hex(Date.now() + ms)}`;
    stubFetch((url) =>
      url.includes("/embed/captioned/")
        ? new Response("no", { status: 404 })
        : (kkAnswers(file, "video/mp4")(url) ??
          new Response("no", { status: 404 })),
    );
    await resolveInstagramVideoMetadata(REEL_URL, { bypassCache: true });
  }

  it("skips the write when only 1-59 seconds are left after the margin", async () => {
    await resolveExpiringIn(5 * 60_000 + 30_000);
    expect(cacheSet).not.toHaveBeenCalled();
  });

  it("still writes a result that lives long enough", async () => {
    await resolveExpiringIn(20 * 60_000);
    expect(cacheSet).toHaveBeenCalledTimes(1);
    expect(vi.mocked(cacheSet).mock.calls[0][2]).toBeGreaterThanOrEqual(60);
  });
});

const CDN = "https://scontent.cdninstagram.com";
const POST_URL = "https://www.instagram.com/p/DSW8Xx6jTQn/";

type Slide = { video?: string; image: string };

/** An embed page whose slides are given; a video slide without `video` lacks its MP4. */
function carouselPage(slides: Array<Slide & { isVideo?: boolean }>) {
  const node = (slide: Slide & { isVideo?: boolean }) => ({
    is_video: slide.isVideo ?? Boolean(slide.video),
    display_url: slide.image,
    ...(slide.video ? { video_url: slide.video } : {}),
  });
  const context = {
    gql_data: {
      shortcode_media: {
        owner: { username: "someone" },
        edge_sidecar_to_children: {
          edges: slides.map((slide) => ({ node: node(slide) })),
        },
      },
    },
  };
  return html(
    `<html><body>"contextJSON":${JSON.stringify(JSON.stringify(context))}</body></html>`,
  );
}

function kkAnswers(file: string, contentType: string) {
  return (url: string): Response | null => {
    if (url.startsWith("https://kkinstagram.com/")) {
      return new Response(null, { status: 302, headers: { location: file } });
    }
    if (url === file) {
      return new Response("v", {
        status: 206,
        headers: { "content-type": contentType },
      });
    }
    return null;
  };
}

describe("Instagram carousels and kkinstagram's single file", () => {
  const poster = (n: number) => `${CDN}/poster-${n}.jpg`;
  const mp4 = (n: number) => `${CDN}/v-${n}.mp4?oe=6B11035D`;
  const KK_VIDEO = `${CDN}/o1/v/kk.mp4?oe=6B11035D`;

  it("fills only the first item, with its own poster, and keeps every other item in place", async () => {
    stubFetch((url) => {
      if (url.includes("/embed/captioned/")) {
        return carouselPage([
          { image: poster(0), isVideo: true },
          { image: poster(1) },
          { image: poster(2), video: mp4(2) },
        ]);
      }
      return (
        kkAnswers(KK_VIDEO, "video/mp4")(url) ??
        new Response("no", { status: 404 })
      );
    });
    const result = await resolveInstagramVideoMetadata(POST_URL, {
      bypassCache: true,
    });
    expect(result?.media).toHaveLength(3);
    expect(result?.media?.[0]).toMatchObject({
      type: "video",
      url: KK_VIDEO,
      thumbnailUrl: poster(0),
    });
    expect(result?.media?.[1]).toMatchObject({ type: "image", url: poster(1) });
    expect(result?.media?.[2]).toMatchObject({
      type: "video",
      url: mp4(2),
      thumbnailUrl: poster(2),
    });
    expect(result?.videoUrl).toBe(KK_VIDEO);
    expect(result?.media?.filter((item) => item.url === KK_VIDEO)).toHaveLength(
      1,
    );
  });

  it("ignores kk, and does not ask it, when the first item is not the video lacking its MP4", async () => {
    workerEnv.INSTAGRAM_SESSIONID = "sessionid";
    workerEnv.INSTAGRAM_CSRFTOKEN = "csrftoken";
    const calls = stubFetch((url) => {
      if (url.includes("/embed/captioned/")) {
        return carouselPage([
          { image: poster(0) },
          { image: poster(1), isVideo: true },
        ]);
      }
      if (url.startsWith("https://i.instagram.com/api/v1/media/")) {
        return Response.json({ items: [] });
      }
      return (
        kkAnswers(KK_VIDEO, "video/mp4")(url) ??
        new Response("no", { status: 404 })
      );
    });
    const result = await resolveInstagramVideoMetadata(POST_URL, {
      bypassCache: true,
    });
    expect(calls.some((u) => u.includes("kkinstagram"))).toBe(false);
    expect(calls.some((u) => u.includes("i.instagram.com"))).toBe(true);
    expect(result?.media?.map((item) => [item.type, item.url])).toEqual([
      ["image", poster(0)],
      ["image", poster(1)],
    ]);
    expect(result?.videoUrl).toBeNull();
  });

  it("never lets an image from kk replace or join a carousel", async () => {
    stubFetch((url) => {
      if (url.includes("/embed/captioned/")) {
        return carouselPage([
          { image: poster(0), isVideo: true },
          { image: poster(1) },
        ]);
      }
      return (
        kkAnswers(`${CDN}/kk.jpg`, "image/jpeg")(url) ??
        new Response("no", { status: 404 })
      );
    });
    const result = await resolveInstagramVideoMetadata(POST_URL, {
      bypassCache: true,
    });
    expect(result?.media?.map((item) => item.url)).toEqual([
      poster(0),
      poster(1),
    ]);
    expect(result?.videoUrl).toBeNull();
  });

  it("still asks the session after kk filled item 0 while another item lacks its MP4", async () => {
    workerEnv.INSTAGRAM_SESSIONID = "sessionid";
    workerEnv.INSTAGRAM_CSRFTOKEN = "csrftoken";
    const calls = stubFetch((url) => {
      if (url.includes("/embed/captioned/")) {
        return carouselPage([
          { image: poster(0), isVideo: true },
          { image: poster(1), isVideo: true },
        ]);
      }
      if (url.startsWith("https://i.instagram.com/api/v1/media/")) {
        return Response.json({ items: [] });
      }
      return (
        kkAnswers(KK_VIDEO, "video/mp4")(url) ??
        new Response("no", { status: 404 })
      );
    });
    const result = await resolveInstagramVideoMetadata(POST_URL, {
      bypassCache: true,
    });
    const kk = calls.findIndex((u) => u.includes("kkinstagram.com"));
    const session = calls.findIndex((u) => u.includes("i.instagram.com"));
    expect(kk).toBeGreaterThan(0);
    expect(session).toBeGreaterThan(kk);
    expect(result?.media?.map((item) => [item.type, item.url])).toEqual([
      ["video", KK_VIDEO],
      ["image", poster(1)],
    ]);
  });

  it("does not ask the session once kk filled the only missing video", async () => {
    workerEnv.INSTAGRAM_SESSIONID = "sessionid";
    workerEnv.INSTAGRAM_CSRFTOKEN = "csrftoken";
    const calls = stubFetch((url) => {
      if (url.includes("/embed/captioned/")) {
        return carouselPage([
          { image: poster(0), isVideo: true },
          { image: poster(1) },
        ]);
      }
      return (
        kkAnswers(KK_VIDEO, "video/mp4")(url) ??
        new Response("no", { status: 404 })
      );
    });
    await resolveInstagramVideoMetadata(POST_URL, { bypassCache: true });
    expect(calls.some((u) => u.includes("i.instagram.com"))).toBe(false);
  });
});

describe("Instagram cache lifetime", () => {
  const base = (url: string): InstagramVideoResult =>
    ({ videoUrl: url, thumbnailUrl: null }) as unknown as InstagramVideoResult;

  it("is the whole TTL for unsigned links and never past a signed expiry", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-28T00:00:00Z"));
    const now = Date.now();
    const hex = (ms: number) =>
      Math.floor(ms / 1000)
        .toString(16)
        .toUpperCase();
    const soon = getInstagramMetadataCacheTtl(
      base(
        `https://scontent.cdninstagram.com/a.mp4?oe=${hex(now + 20 * 60_000)}`,
      ),
    );
    expect(soon).toBeGreaterThan(0);
    expect(soon).toBeLessThanOrEqual(15 * 60);
    expect(
      getInstagramMetadataCacheTtl(
        base(`https://scontent.cdninstagram.com/a.mp4?oe=${hex(now - 60_000)}`),
      ),
    ).toBe(0);
  });

  it("does not trust a link claiming to outlive the 105 h service lifetime", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-28T00:00:00Z"));
    const far = Date.now() + INSTAGRAM_SIGNED_LIFETIME_MS * 3;
    const ttl = getInstagramMetadataCacheTtl(
      base(
        `https://scontent.cdninstagram.com/a.mp4?oe=${Math.floor(far / 1000).toString(16)}`,
      ),
    );
    expect(ttl * 1000).toBeLessThanOrEqual(INSTAGRAM_SIGNED_LIFETIME_MS);
  });
});
