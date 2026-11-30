import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchBlueskyPost,
  fetchKkInstagramMedia,
  fetchTnktokSource,
  parseBlueskyPostUrl,
  readTnktokOg,
} from "../embed-fallback-sources";

const IG_CDN = "https://scontent.cdninstagram.com/v/a.jpg?oe=6B11035D";
const TT_CDN =
  "https://v16m-default.tiktokcdn-us.com/ba26aec88c1f8f16934642d822334cbe/6b0b91df/video/tos/x/?a=1";

const html = (head: string) =>
  new Response(`<html><head>${head}</head><body></body></html>`, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const redirect = (to: string) =>
  new Response(null, { status: 302, headers: { location: to } });

let calls: string[];
let responder: (url: string) => Response | Promise<Response>;

beforeEach(() => {
  calls = [];
  responder = () => new Response("nope", { status: 500 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push(url);
      return responder(url);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("readTnktokOg", () => {
  it("reads author, handle and caption", () => {
    const og = readTnktokOg(
      `<meta property="og:title" content="NASA (@nasa)"><meta property="og:description" content="Liftoff 🚀"><meta property="og:video:width" content="576"><meta property="og:video:height" content="1024">`,
    );
    expect(og).toMatchObject({
      authorName: "NASA",
      authorHandle: "nasa",
      caption: "Liftoff 🚀",
      width: 576,
      height: 1024,
    });
  });

  it("strips the service's promo from the caption", () => {
    const og = readTnktokOg(
      `<meta property="og:title" content="NASA (@nasa)"><meta property="og:description" content="Liftoff\nPowered by tnktok - donate on Ko-fi">`,
    );
    expect(og?.caption).toBe("Liftoff");
  });

  it.each([
    "Notice",
    "❌ Video unavailable",
    "Just a moment...",
    "Login • Instagram",
  ])("is null for a %s page", (title) => {
    expect(
      readTnktokOg(`<meta property="og:title" content="${title}">`),
    ).toBeNull();
  });

  it("is null for a page with no tags", () => {
    expect(readTnktokOg("<title>hi</title>")).toBeNull();
  });
});

describe("fetchTnktokSource", () => {
  it("returns the video and the page's caption, asking only canonical URLs", async () => {
    responder = (url) => {
      if (url.startsWith("https://d.tnktok.com")) {
        return url === "https://d.tnktok.com/@nasa/video/123"
          ? redirect(TT_CDN)
          : new Response("v", {
              status: 206,
              headers: { "content-type": "video/mp4" },
            });
      }
      if (url === TT_CDN) {
        return new Response("v", {
          status: 206,
          headers: { "content-type": "video/mp4" },
        });
      }
      return html(
        `<meta property="og:title" content="NASA (@nasa)"><meta property="og:description" content="hi">`,
      );
    };
    const answer = await fetchTnktokSource({ id: "123", handle: "nasa" });
    expect(answer.video?.url).toBe(TT_CDN);
    expect(answer.video?.expiresAtMs).toBe(0x6b0b91df * 1000);
    expect(answer.og?.caption).toBe("hi");
    expect(calls).toContain("https://tnktok.com/@nasa/video/123");
    for (const url of calls) expect(url).not.toMatch(/\?(?!oe=|a=)/);
  });

  it("uses the generate route without a handle", async () => {
    responder = () => new Response("no", { status: 404 });
    await fetchTnktokSource({ id: "123" });
    expect(calls).toContain("https://d.tnktok.com/generate/video/123");
    expect(calls).toContain("https://tnktok.com/video/123");
  });

  it("keeps the OG answer when the video redirect goes somewhere disallowed", async () => {
    responder = (url) =>
      url.startsWith("https://d.tnktok.com")
        ? redirect("https://evil.example.com/v.mp4")
        : html(`<meta property="og:title" content="NASA (@nasa)">`);
    const answer = await fetchTnktokSource({ id: "9", handle: "nasa" });
    expect(answer.video).toBeNull();
    expect(answer.og?.authorHandle).toBe("nasa");
    expect(calls.some((u) => u.includes("evil.example.com"))).toBe(false);
  });

  it("is not a video when the redirect lands on an image or HTML", async () => {
    responder = (url) =>
      url === "https://d.tnktok.com/@u/video/5"
        ? redirect(TT_CDN)
        : url === TT_CDN
          ? new Response("<html>", {
              status: 200,
              headers: { "content-type": "text/html" },
            })
          : new Response("no", { status: 404 });
    const answer = await fetchTnktokSource({ id: "5", handle: "u" });
    expect(answer).toEqual({ video: null, og: null });
  });

  it("throws only when both requests fail", async () => {
    responder = () => {
      throw new Error("network");
    };
    await expect(fetchTnktokSource({ id: "5", handle: "u" })).rejects.toThrow();
  });

  it("does not request a post whose handle would break out of the path", async () => {
    responder = () => new Response("no", { status: 404 });
    await fetchTnktokSource({ id: "5", handle: "a/../../x?y=1" });
    for (const url of calls) {
      expect(new URL(url).search).toBe("");
      expect(new URL(url).pathname.split("/")).not.toContain("..");
    }
  });
});

describe("fetchKkInstagramMedia", () => {
  it("returns the CDN media for a post", async () => {
    responder = (url) =>
      url === "https://kkinstagram.com/p/DSW8Xx6jTQn/"
        ? redirect(IG_CDN)
        : new Response("i", {
            status: 206,
            headers: { "content-type": "image/jpeg" },
          });
    const media = await fetchKkInstagramMedia({ shortcode: "DSW8Xx6jTQn" });
    expect(media).toMatchObject({ url: IG_CDN, kind: "image" });
  });

  it("asks the reel path for reels", async () => {
    responder = () => new Response("no", { status: 404 });
    await fetchKkInstagramMedia({ shortcode: "DSW8Xx6jTQn", kind: "reel" });
    expect(calls).toEqual(["https://kkinstagram.com/reel/DSW8Xx6jTQn/"]);
  });

  it.each(["", "a/b", "abc?x=1", "../../x", "ab"])(
    "refuses shortcode %j without a request",
    async (shortcode) => {
      expect(await fetchKkInstagramMedia({ shortcode })).toBeNull();
      expect(calls).toEqual([]);
    },
  );

  it("is null for an ad page on the service itself", async () => {
    responder = () => html("<title>Notice</title>");
    expect(
      await fetchKkInstagramMedia({ shortcode: "DSW8Xx6jTQn" }),
    ).toBeNull();
  });
});

describe("parseBlueskyPostUrl", () => {
  it("reads handle and DID forms", () => {
    expect(
      parseBlueskyPostUrl(
        "https://bsky.app/profile/Alice.bsky.social/post/3kabc",
      ),
    ).toEqual({ actor: "alice.bsky.social", rkey: "3kabc" });
    expect(
      parseBlueskyPostUrl("https://bsky.app/profile/did:plc:abc123/post/3kabc"),
    ).toEqual({ actor: "did:plc:abc123", rkey: "3kabc" });
  });
  it.each([
    "https://bsky.app/profile/alice.bsky.social",
    "https://bsky.app/profile/a b/post/3k",
    "https://bsky.app/profile/alice.bsky.social/post/",
    "https://bsky.app/profile/alice.bsky.social/post/3k/extra",
    "nope",
  ])("rejects %s", (url) => {
    expect(parseBlueskyPostUrl(url)).toBeNull();
  });
});

describe("fetchBlueskyPost", () => {
  const post = {
    uri: "at://did:plc:abc/app.bsky.feed.post/3k",
    author: { did: "did:plc:abc", handle: "alice.bsky.social" },
    record: { text: "hello" },
  };

  it("resolves a handle then reads the post", async () => {
    responder = (url) =>
      url.includes("resolveHandle")
        ? json({ did: "did:plc:abc" })
        : json({ posts: [post] });
    const result = await fetchBlueskyPost("alice.bsky.social", "3k");
    expect(result.status).toBe("ok");
    expect(calls[1]).toContain(
      encodeURIComponent("at://did:plc:abc/app.bsky.feed.post/3k"),
    );
  });

  it("skips resolution for a DID", async () => {
    responder = () => json({ posts: [post] });
    await fetchBlueskyPost("did:plc:abc", "3k");
    expect(calls).toHaveLength(1);
  });

  it("is gone only when getPosts itself lists no post", async () => {
    responder = () => json({ posts: [] });
    expect(await fetchBlueskyPost("did:plc:abc", "3k")).toEqual({
      status: "gone",
    });
  });

  it.each([
    ["an empty object", {}],
    ["posts as an object", { posts: {} }],
    ["posts as null", { posts: null }],
    ["a JSON array", []],
    ["JSON null", null],
    ["an error body", { error: "InternalServerError" }],
  ])("is unavailable, never gone, for a 200 with %s", async (_label, body) => {
    responder = () => json(body);
    expect(await fetchBlueskyPost("did:plc:abc", "3k")).toEqual({
      status: "unavailable",
      transient: true,
    });
  });

  it("is unavailable when posts lists only entries it cannot read", async () => {
    responder = () => json({ posts: ["junk", 3] });
    expect((await fetchBlueskyPost("did:plc:abc", "3k")).status).toBe(
      "unavailable",
    );
  });

  it("is unavailable, never gone, when the handle does not resolve", async () => {
    for (const status of [400, 404]) {
      responder = () => json({ error: "InvalidRequest" }, status);
      expect(await fetchBlueskyPost("nobody.bsky.social", "3k")).toEqual({
        status: "unavailable",
        transient: true,
      });
      expect(calls.every((url) => url.includes("resolveHandle"))).toBe(true);
      calls.length = 0;
    }
  });

  it("is unavailable, not ok, when the author hid the post from logged-out viewers", async () => {
    const hidden = {
      ...post,
      author: {
        ...post.author,
        labels: [{ val: "!no-unauthenticated", src: "did:plc:abc" }],
      },
    };
    responder = () => json({ posts: [hidden] });
    expect(await fetchBlueskyPost("did:plc:abc", "3k")).toEqual({
      status: "unavailable",
      transient: false,
    });
    // A withdrawn label no longer hides it.
    const shown = {
      ...hidden,
      author: {
        ...post.author,
        labels: [
          { val: "!no-unauthenticated" },
          { val: "!no-unauthenticated", neg: true },
        ],
      },
    };
    responder = () => json({ posts: [shown] });
    expect((await fetchBlueskyPost("did:plc:abc", "3k")).status).toBe("ok");
  });

  it("is unavailable, never gone, for rate limits, 5xx, HTML and network errors", async () => {
    responder = () => new Response("slow", { status: 429 });
    expect(await fetchBlueskyPost("did:plc:abc", "3k")).toEqual({
      status: "unavailable",
      transient: true,
    });
    responder = () => new Response("oops", { status: 502 });
    expect((await fetchBlueskyPost("did:plc:abc", "3k")).status).toBe(
      "unavailable",
    );
    responder = () => html("<title>Notice</title>");
    expect((await fetchBlueskyPost("did:plc:abc", "3k")).status).toBe(
      "unavailable",
    );
    responder = () => {
      throw new Error("down");
    };
    expect((await fetchBlueskyPost("did:plc:abc", "3k")).status).toBe(
      "unavailable",
    );
  });
});
