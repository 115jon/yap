import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  store: new Map<string, { value: unknown; ttl: number }>(),
  resolveInstagramVideoMetadataMock: vi.fn(),
}));

vi.mock("@/lib/cache", () => ({
  cacheGet: vi.fn(async (key: string) => hoisted.store.get(key)?.value ?? null),
  cacheSet: vi.fn(async (key: string, value: unknown, ttl: number) => {
    hoisted.store.set(key, { value: JSON.parse(JSON.stringify(value)), ttl });
  }),
}));
vi.mock("@/lib/instagram-video-resolver", () => ({
  resolveInstagramVideoMetadata: hoisted.resolveInstagramVideoMetadataMock,
}));

import { extractAndProcessEmbedsWithStatus } from "../embed-fetcher";

const X_URL = "https://x.com/someone/status/2057892777069883519";
const BSKY_URL = "https://bsky.app/profile/alice.bsky.social/post/3kabcdefghij";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const htmlPage = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html" } });

function stub(route: (url: string) => Response | Promise<Response>) {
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

beforeEach(() => hoisted.store.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  hoisted.resolveInstagramVideoMetadataMock.mockReset();
});

describe("X: api.vxtwitter.com's 200 HTML", () => {
  const notFound = () => json({ code: 404, message: "NOT_FOUND" }, 404);

  it("with the fxtwitter mirrors saying not found, is unavailable and never an embed's content", async () => {
    stub((url) => {
      if (url.startsWith("https://api.vxtwitter.com")) {
        return htmlPage("<html><title>Notice: advert</title>buy now</html>");
      }
      if (url.startsWith("https://api.fxtwitter.com")) return notFound();
      return new Response("nf", { status: 404 });
    });
    const result = await extractAndProcessEmbedsWithStatus(X_URL);
    expect(result.embeds).toHaveLength(1);
    expect(result.embeds[0]).toMatchObject({ unavailable: true });
    expect(JSON.stringify(result.embeds[0])).not.toContain("advert");
  });

  it("does not tombstone when another mirror failed in a way that explains it (a bot wall)", async () => {
    stub((url) => {
      if (url.startsWith("https://api.vxtwitter.com"))
        return htmlPage("<html>gone</html>");
      if (url.startsWith("https://api.fxtwitter.com")) {
        return htmlPage("<html>Just a moment...</html>");
      }
      return new Response("nf", { status: 404 });
    });
    const result = await extractAndProcessEmbedsWithStatus(X_URL);
    expect(result.embeds.some((e) => e.unavailable)).toBe(false);
  });

  it("does not tombstone when the fxtwitter mirrors answered 200 JSON with nothing readable", async () => {
    stub((url) => {
      if (url.startsWith("https://api.vxtwitter.com"))
        return htmlPage("<html>gone</html>");
      if (url.startsWith("https://api.fxtwitter.com")) return json(null);
      return new Response("nf", { status: 404 });
    });
    const result = await extractAndProcessEmbedsWithStatus(X_URL);
    expect(result.embeds.some((e) => e.unavailable)).toBe(false);
  });

  it("tombstones on vx's HTML alone when the other mirrors only said no such tweet", async () => {
    stub((url) => {
      if (url.startsWith("https://api.vxtwitter.com"))
        return htmlPage("<html>gone</html>");
      if (url.startsWith("https://api.fxtwitter.com")) {
        return json({ code: 404, message: "NOT_FOUND" });
      }
      return new Response("nf", { status: 404 });
    });
    const result = await extractAndProcessEmbedsWithStatus(X_URL);
    expect(result.embeds[0]).toMatchObject({ unavailable: true });
  });

  it("does not tombstone while a mirror is transiently down", async () => {
    stub((url) => {
      if (url.startsWith("https://api.vxtwitter.com"))
        return htmlPage("<html>gone</html>");
      return new Response("busy", { status: 503 });
    });
    const result = await extractAndProcessEmbedsWithStatus(X_URL);
    expect(result.embeds.some((e) => e.unavailable)).toBe(false);
    expect(result.hadFailures).toBe(true);
  });
});

describe("Bluesky from the public AppView", () => {
  const post = {
    uri: "at://did:plc:abc/app.bsky.feed.post/3kabcdefghij",
    author: {
      did: "did:plc:abc",
      handle: "alice.bsky.social",
      displayName: "Alice",
      avatar: "https://cdn.bsky.app/img/avatar/plain/a.jpg",
    },
    record: { text: "hello world", createdAt: "2026-11-01T00:00:00Z" },
    replyCount: 2,
    repostCount: 3,
    likeCount: 4,
    embed: {
      $type: "app.bsky.embed.images#view",
      images: [
        {
          thumb: "https://cdn.bsky.app/img/feed_thumbnail/plain/t.jpg",
          fullsize: "https://cdn.bsky.app/img/feed_fullsize/plain/f.jpg",
          alt: "a cat",
          aspectRatio: { width: 800, height: 600 },
        },
      ],
    },
  };

  it("builds the card from getPosts: text, author, avatar, counts and images", async () => {
    const calls = stub((url) =>
      url.includes("resolveHandle")
        ? json({ did: "did:plc:abc" })
        : url.includes("getPosts")
          ? json({ posts: [post] })
          : new Response("unexpected", { status: 500 }),
    );
    const { embeds } = await extractAndProcessEmbedsWithStatus(BSKY_URL);
    expect(calls[0]).toContain("public.api.bsky.app");
    expect(calls.every((u) => u.includes("public.api.bsky.app"))).toBe(true);
    expect(embeds[0]).toMatchObject({
      rawDescription: "hello world",
      author: {
        name: "Alice (@alice.bsky.social)",
        iconURL: "https://cdn.bsky.app/img/avatar/plain/a.jpg",
      },
      metrics: { replies: 2, retweets: 3, likes: 4 },
    });
    expect(embeds[0].media?.[0]).toMatchObject({ type: "image" });
  });

  it("is unavailable when Bluesky itself lists no such post", async () => {
    stub((url) =>
      url.includes("resolveHandle")
        ? json({ did: "did:plc:abc" })
        : json({ posts: [] }),
    );
    const { embeds } = await extractAndProcessEmbedsWithStatus(BSKY_URL);
    expect(embeds[0]).toMatchObject({ unavailable: true });
  });

  const ogPage = () =>
    htmlPage(
      `<html><head><meta property="og:title" content="Alice (@alice.bsky.social)"><meta property="og:description" content="from the page"></head></html>`,
    );

  it("does not tombstone when the handle does not resolve: it falls back to the page", async () => {
    const calls = stub((url) =>
      url.includes("resolveHandle")
        ? json({ error: "InvalidRequest" }, 400)
        : url.includes("public.api.bsky.app")
          ? new Response("unexpected", { status: 500 })
          : ogPage(),
    );
    const { embeds } = await extractAndProcessEmbedsWithStatus(BSKY_URL);
    expect(embeds.some((e) => e.unavailable)).toBe(false);
    expect(calls.some((u) => u.startsWith("https://bsky.app/"))).toBe(true);
  });

  it("does not render a post whose author is hidden from logged-out viewers from the API", async () => {
    const calls = stub((url) =>
      url.includes("resolveHandle")
        ? json({ did: "did:plc:abc" })
        : url.includes("getPosts")
          ? json({
              posts: [
                {
                  ...post,
                  author: {
                    ...post.author,
                    labels: [{ val: "!no-unauthenticated" }],
                  },
                },
              ],
            })
          : ogPage(),
    );
    const { embeds } = await extractAndProcessEmbedsWithStatus(BSKY_URL);
    expect(calls.some((u) => u.startsWith("https://bsky.app/"))).toBe(true);
    const card = JSON.stringify(embeds[0]);
    expect(card).not.toContain("hello world");
    expect(card).not.toContain("cdn.bsky.app");
    expect(embeds[0].unavailable).toBeFalsy();
  });

  it.each(["porn", "sexual", "nudity", "graphic-media"])(
    "keeps text and author but drops images when the post is labelled %s",
    async (val) => {
      stub((url) =>
        url.includes("resolveHandle")
          ? json({ did: "did:plc:abc" })
          : json({ posts: [{ ...post, labels: [{ val }] }] }),
      );
      const { embeds } = await extractAndProcessEmbedsWithStatus(BSKY_URL);
      expect(embeds[0]).toMatchObject({
        rawDescription: "hello world",
        author: {
          name: "Alice (@alice.bsky.social)",
          iconURL: "https://cdn.bsky.app/img/avatar/plain/a.jpg",
        },
      });
      expect(embeds[0].media).toBeUndefined();
      expect(embeds[0].thumbnail).toBeUndefined();
    },
  );

  it("drops the images, link thumbnail and avatar when the account is labelled", async () => {
    stub((url) =>
      url.includes("resolveHandle")
        ? json({ did: "did:plc:abc" })
        : json({
            posts: [
              {
                ...post,
                author: { ...post.author, labels: [{ val: "porn" }] },
                embed: {
                  $type: "app.bsky.embed.external#view",
                  external: {
                    uri: "https://example.com/a",
                    title: "A",
                    thumb:
                      "https://cdn.bsky.app/img/feed_thumbnail/plain/x.jpg",
                  },
                },
              },
            ],
          }),
    );
    const { embeds } = await extractAndProcessEmbedsWithStatus(BSKY_URL);
    expect(embeds[0].rawDescription).toBe("hello world");
    expect(embeds[0].author?.name).toBe("Alice (@alice.bsky.social)");
    expect(embeds[0].author?.iconURL).toBeUndefined();
    expect(embeds[0].thumbnail).toBeUndefined();
    expect(embeds[0].externalCard?.image).toBeUndefined();
  });

  it("keeps the images for an unrelated or withdrawn label", async () => {
    stub((url) =>
      url.includes("resolveHandle")
        ? json({ did: "did:plc:abc" })
        : json({
            posts: [
              {
                ...post,
                labels: [
                  { val: "porn" },
                  { val: "porn", neg: true },
                  { val: "spam" },
                ],
              },
            ],
          }),
    );
    const { embeds } = await extractAndProcessEmbedsWithStatus(BSKY_URL);
    expect(embeds[0].media?.[0]).toMatchObject({ type: "image" });
  });

  it("keeps only web links on a link card: no javascript:, data: or ftp: URI", async () => {
    const withCard = (uri: string) => {
      hoisted.store.clear();
      stub((url) =>
        url.includes("resolveHandle")
          ? json({ did: "did:plc:abc" })
          : json({
              posts: [
                {
                  ...post,
                  embed: {
                    $type: "app.bsky.embed.external#view",
                    external: { uri, title: "A", description: "d" },
                  },
                },
              ],
            }),
      );
      return extractAndProcessEmbedsWithStatus(BSKY_URL);
    };
    for (const uri of [
      "javascript:alert(1)",
      "data:text/html,<script>1</script>",
      "ftp://example.com/a",
      "not a url",
    ]) {
      const { embeds } = await withCard(uri);
      expect(embeds[0].externalCard).toBeUndefined();
    }
    const { embeds } = await withCard("https://example.com/a");
    expect(embeds[0].externalCard).toMatchObject({
      url: "https://example.com/a",
      domain: "example.com",
    });
  });

  const freshFor = () => {
    const [entry] = [...hoisted.store.values()];
    return (entry.value as { freshUntil: number }).freshUntil - Date.now();
  };

  it("caches the page's stand-in card only briefly when the API was down for a moment", async () => {
    stub((url) =>
      url.includes("public.api.bsky.app")
        ? new Response("slow down", { status: 429 })
        : ogPage(),
    );
    const { embeds } = await extractAndProcessEmbedsWithStatus(BSKY_URL);
    expect(embeds[0].rawDescription).toBe("from the page");
    expect(freshFor()).toBeLessThanOrEqual(2 * 60_000);
  });

  it("keeps the usual freshness for the page's card when the author hid the post", async () => {
    stub((url) =>
      url.includes("resolveHandle")
        ? json({ did: "did:plc:abc" })
        : url.includes("getPosts")
          ? json({
              posts: [
                {
                  ...post,
                  author: {
                    ...post.author,
                    labels: [{ val: "!no-unauthenticated" }],
                  },
                },
              ],
            })
          : ogPage(),
    );
    await extractAndProcessEmbedsWithStatus(BSKY_URL);
    expect(freshFor()).toBeGreaterThan(60 * 60_000);
  });

  it("is not unavailable when the API is rate limited: it falls back to the page", async () => {
    const calls = stub((url) =>
      url.includes("public.api.bsky.app")
        ? new Response("slow down", { status: 429 })
        : htmlPage(
            `<html><head><meta property="og:title" content="Alice (@alice.bsky.social)"><meta property="og:description" content="from the page"></head></html>`,
          ),
    );
    const { embeds } = await extractAndProcessEmbedsWithStatus(BSKY_URL);
    expect(embeds.some((e) => e.unavailable)).toBe(false);
    expect(calls.some((u) => u.startsWith("https://bsky.app/"))).toBe(true);
  });
});

describe("Instagram's 'gone' against a file only kkinstagram had", () => {
  const IG_URL = "https://www.instagram.com/p/DSW8Xx6jTQn/";
  const gone = (url: string) =>
    url.includes("oembed")
      ? json({ message: "gone" }, 404)
      : new Response("nf", { status: 404 });
  const kkFile = {
    videoUrl: "https://scontent.cdninstagram.com/v.mp4",
    thumbnailUrl: null,
    title: null,
    durationSeconds: null,
    media: [
      {
        type: "video",
        url: "https://scontent.cdninstagram.com/v.mp4",
        contentType: "video/mp4",
      },
    ],
  };

  it("is unavailable when oEmbed says 404 and the media came from kk alone", async () => {
    hoisted.resolveInstagramVideoMetadataMock.mockResolvedValue({
      ...kkFile,
      mediaFromKkOnly: true,
    });
    stub(gone);
    const { embeds } = await extractAndProcessEmbedsWithStatus(IG_URL);
    expect(embeds[0]).toMatchObject({ unavailable: true });
    expect(embeds[0].video).toBeUndefined();
  });

  it("still shows media Instagram's own pages described, whatever oEmbed says", async () => {
    hoisted.resolveInstagramVideoMetadataMock.mockResolvedValue(kkFile);
    stub(gone);
    const { embeds } = await extractAndProcessEmbedsWithStatus(IG_URL);
    expect(embeds[0].unavailable).toBeFalsy();
    expect(embeds[0].video?.url).toBe(
      "https://scontent.cdninstagram.com/v.mp4",
    );
  });

  it("shows kk's file when oEmbed did not say gone", async () => {
    hoisted.resolveInstagramVideoMetadataMock.mockResolvedValue({
      ...kkFile,
      mediaFromKkOnly: true,
    });
    stub((url) =>
      url.includes("oembed")
        ? new Response("busy", { status: 503 })
        : new Response("nf", { status: 404 }),
    );
    const { embeds } = await extractAndProcessEmbedsWithStatus(IG_URL);
    expect(embeds[0].video?.url).toBe(
      "https://scontent.cdninstagram.com/v.mp4",
    );
  });
});

describe("embed cache lifetime", () => {
  const IG_URL = "https://www.instagram.com/p/DSW8Xx6jTQn/";
  const hex = (ms: number) =>
    Math.floor(ms / 1000)
      .toString(16)
      .toUpperCase();
  const oembed = () =>
    json({
      title: "t",
      author_name: "a",
      author_url: "https://www.instagram.com/a",
      provider_name: "Instagram",
      provider_url: "https://www.instagram.com",
      thumbnail_url: "https://scontent.cdninstagram.com/thumb.jpg",
    });

  async function run(expiryOffsetMs: number) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T00:00:00Z"));
    hoisted.resolveInstagramVideoMetadataMock.mockResolvedValue({
      videoUrl: `https://scontent.cdninstagram.com/v.mp4?oe=${hex(Date.now() + expiryOffsetMs)}`,
      thumbnailUrl: "https://scontent.cdninstagram.com/thumb.jpg",
      title: "t",
      durationSeconds: 5,
    });
    stub((url) =>
      url.includes("oembed") ? oembed() : new Response("nf", { status: 404 }),
    );
    await extractAndProcessEmbedsWithStatus(IG_URL);
    return [...hoisted.store.values()].map((entry) => entry.ttl);
  }

  it("keeps an embed no longer than its signed URL lives, less the margin", async () => {
    const ttls = await run(20 * 60_000);
    expect(ttls.length).toBeGreaterThan(0);
    for (const ttl of ttls) expect(ttl).toBeLessThanOrEqual(15 * 60);
  });

  it("does not write an embed whose signature leaves under a minute, which KV would refuse", async () => {
    // 30 s past the 5 minute margin.
    await run(5 * 60_000 + 30_000);
    expect(hoisted.store.size).toBe(0);
  });

  it("is bounded by media URLs only, not by what a post's text says", async () => {
    stub((url) =>
      url.includes("resolveHandle")
        ? json({ did: "did:plc:abc" })
        : json({
            posts: [
              {
                uri: "at://did:plc:abc/app.bsky.feed.post/3kabcdefghij",
                author: { handle: "alice.bsky.social", displayName: "Alice" },
                record: {
                  text: "see https://x.example/a.jpg?x-expires=1000000000&oe=00000001 for the old link",
                },
              },
            ],
          }),
    );
    await extractAndProcessEmbedsWithStatus(BSKY_URL);
    const [entry] = [...hoisted.store.values()];
    expect(entry?.ttl).toBeGreaterThan(24 * 60 * 60);
  });

  it("does not store an embed whose signature has already lapsed", async () => {
    const ttls = await run(-60_000);
    expect(ttls.every((ttl) => ttl > 0)).toBe(true);
    expect(JSON.stringify([...hoisted.store.values()])).not.toContain("v.mp4");
  });
});
