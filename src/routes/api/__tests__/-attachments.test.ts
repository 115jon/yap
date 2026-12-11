import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getBucket: vi.fn(),
  getDB: vi.fn(),
  getEnv: vi.fn(),
  requireAuth: vi.fn(),
  requireChannelAccess: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({
  apiError: (message: string, status: number) =>
    Response.json({ error: message }, { status }),
  getBucket: mocks.getBucket,
  getDB: mocks.getDB,
  getEnv: mocks.getEnv,
  requireAuth: mocks.requireAuth,
}));

vi.mock("cloudflare:workers", () => ({
  env: {},
  waitUntil: (work: Promise<unknown>) => {
    void work.catch(() => undefined);
  },
}));

vi.mock("@/lib/media-auth", () => ({
  requireMediaAuth: mocks.requireAuth,
}));

vi.mock("@/lib/require-channel-access", () => ({
  requireChannelAccess: mocks.requireChannelAccess,
}));

import { clearMediaAccessMemo } from "@/lib/media-channel-access";
import { GET } from "../attachments/$";

const KEY = "attachments/channel-1/attachment-1/file.txt";
const PNG_KEY = "attachments/channel-1/attachment-1/pic.png";

function url(name = "file.txt", query = "") {
  return `https://meet.test/api/attachments/channel-1/attachment-1/${name}${query}`;
}

function call(name: string, init?: RequestInit, query = "") {
  return GET({
    request: new Request(url(name, query), init),
    params: { _splat: `channel-1/attachment-1/${name}` },
  });
}

function dbReturning(fileKey: string, filename: string) {
  const first = vi.fn().mockResolvedValue({
    file_key: fileKey,
    filename,
    channel_id: "channel-1",
  });
  mocks.getDB.mockReturnValue({
    prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first })) })),
  });
}

function body(bytes = [1, 2, 3]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });
}

function r2Object(
  contentType: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    body: body(),
    size: 12,
    httpEtag: '"etag-1"',
    httpMetadata: { contentType },
    writeHttpMetadata(headers: Headers) {
      headers.set("Content-Type", contentType);
    },
    ...extra,
  };
}

describe("attachment GET", () => {
  const cacheMatch = vi.fn();
  const cachePut = vi.fn();

  beforeEach(() => {
    clearMediaAccessMemo();
    for (const mock of Object.values(mocks)) mock.mockReset();
    cacheMatch.mockReset();
    cachePut.mockReset();
    cacheMatch.mockResolvedValue(undefined);
    cachePut.mockResolvedValue(undefined);
    vi.stubGlobal("caches", { default: { match: cacheMatch, put: cachePut } });
    mocks.requireAuth.mockResolvedValue({ userId: "user-1" });
    mocks.requireChannelAccess.mockResolvedValue({ serverId: "server-1" });
    mocks.getEnv.mockReturnValue({});
    dbReturning(KEY, "file.txt");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("authorization", () => {
    it("rejects unauthorized channel access before reading R2 or the edge cache's copy", async () => {
      mocks.requireChannelAccess.mockResolvedValue(
        Response.json(
          { error: "Channel not found or access denied" },
          { status: 403 },
        ),
      );
      cacheMatch.mockResolvedValue(new Response("secret cached bytes"));
      const bucket = { get: vi.fn(), head: vi.fn() };
      mocks.getBucket.mockReturnValue(bucket);

      const response = await call("file.txt");

      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("secret");
      expect(bucket.get).not.toHaveBeenCalled();
      expect(mocks.requireChannelAccess).toHaveBeenCalledWith(
        "user-1",
        "channel-1",
      );
    });

    it("rejects a URL whose file key does not match the persisted attachment, even with a cached copy", async () => {
      dbReturning("attachments/channel-1/attachment-1/other.txt", "file.txt");
      cacheMatch.mockResolvedValue(new Response("cached"));
      const bucket = { get: vi.fn(), head: vi.fn() };
      mocks.getBucket.mockReturnValue(bucket);

      const response = await call("file.txt");

      expect(response.status).toBe(404);
      expect(bucket.get).not.toHaveBeenCalled();
    });

    it("serves the edge-cache copy once access and the row pass, without touching R2", async () => {
      dbReturning(PNG_KEY, "pic.png");
      cacheMatch.mockResolvedValue(
        new Response("cached-bytes", {
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=31536000, immutable",
          },
        }),
      );
      const bucket = { get: vi.fn(), head: vi.fn() };
      mocks.getBucket.mockReturnValue(bucket);

      const response = await call("pic.png");

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("cached-bytes");
      expect(response.headers.get("Cache-Control")).toBe(
        "private, max-age=31536000, immutable",
      );
      expect(response.headers.get("Vary")).toBe("Origin");
      expect(bucket.get).not.toHaveBeenCalled();
    });
  });

  describe("edge cache", () => {
    it("stores a whole image under the R2 key, not the capability", async () => {
      dbReturning(PNG_KEY, "pic.png");
      const bucket = {
        get: vi.fn().mockResolvedValue(r2Object("image/png")),
        head: vi.fn(),
      };
      mocks.getBucket.mockReturnValue(bucket);

      const response = await call(
        "pic.png",
        undefined,
        "?cap=m1.dXNlcg.9999.sig",
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe(
        "private, max-age=31536000, immutable",
      );
      expect(cachePut).toHaveBeenCalledTimes(1);
      const [keyRequest, stored] = cachePut.mock.calls[0] as [
        Request,
        Response,
      ];
      expect(decodeURIComponent(new URL(keyRequest.url).pathname)).toBe(
        `/${PNG_KEY}`,
      );
      expect(keyRequest.url).not.toContain("cap");
      expect(keyRequest.url).not.toContain("m1.");
      expect(stored.headers.get("Cache-Control")).toBe(
        "public, max-age=31536000, immutable",
      );
      expect(stored.headers.get("Vary")).toBeNull();
      // The same lookup key is read first.
      expect(cacheMatch.mock.calls[0][0].url).toBe(keyRequest.url);
    });

    it("looks up the same key for two readers with different caps", async () => {
      dbReturning(PNG_KEY, "pic.png");
      mocks.getBucket.mockReturnValue({
        get: vi.fn().mockImplementation(async () => r2Object("image/png")),
        head: vi.fn(),
      });
      await call("pic.png", undefined, "?cap=m1.YQ.1.aaa");
      await call("pic.png", undefined, "?cap=m1.Yg.2.bbb");
      expect(cacheMatch.mock.calls[0][0].url).toBe(
        cacheMatch.mock.calls[1][0].url,
      );
    });

    it("does not cache video, other types, ranged reads or an oversized image", async () => {
      dbReturning("attachments/channel-1/attachment-1/clip.mp4", "clip.mp4");
      mocks.getBucket.mockReturnValue({
        get: vi.fn().mockResolvedValue(r2Object("video/mp4")),
        head: vi.fn(),
      });
      const video = await call("clip.mp4");
      expect(video.headers.get("Cache-Control")).toBe("no-store");

      dbReturning(KEY, "file.txt");
      mocks.getBucket.mockReturnValue({
        get: vi.fn().mockResolvedValue(r2Object("text/plain")),
        head: vi.fn(),
      });
      await call("file.txt");

      dbReturning(PNG_KEY, "pic.png");
      mocks.getBucket.mockReturnValue({
        get: vi
          .fn()
          .mockResolvedValue(r2Object("image/png", { size: 26 * 1024 * 1024 })),
        head: vi.fn(),
      });
      await call("pic.png");

      mocks.getBucket.mockReturnValue({
        get: vi
          .fn()
          .mockResolvedValue(
            r2Object("image/png", { range: { offset: 0, length: 4 } }),
          ),
        head: vi.fn(),
      });
      await call("pic.png", { headers: { Range: "bytes=0-3" } });

      expect(cachePut).not.toHaveBeenCalled();
      // A ranged request does not read the cache either.
      expect(cacheMatch).toHaveBeenCalledTimes(3);
    });

    it("never caches an SVG, which is served as a download", async () => {
      dbReturning("attachments/channel-1/attachment-1/a.svg", "a.svg");
      mocks.getBucket.mockReturnValue({
        get: vi.fn().mockResolvedValue(r2Object("image/svg+xml")),
        head: vi.fn(),
      });
      const response = await call("a.svg");
      expect(response.headers.get("Content-Type")).toBe(
        "application/octet-stream",
      );
      expect(cachePut).not.toHaveBeenCalled();
    });
  });

  describe("one R2 read", () => {
    it("passes the range and the request's conditional headers to a single get", async () => {
      const bucket = {
        head: vi.fn(),
        get: vi
          .fn()
          .mockResolvedValue(
            r2Object("text/plain", { range: { offset: 2, length: 3 } }),
          ),
      };
      mocks.getBucket.mockReturnValue(bucket);

      const response = await call("file.txt", {
        headers: { Range: "bytes=2-4", "If-None-Match": '"etag-1"' },
      });

      expect(response.status).toBe(206);
      expect(response.headers.get("Content-Range")).toBe("bytes 2-4/12");
      expect(response.headers.get("Content-Length")).toBe("3");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(bucket.head).not.toHaveBeenCalled();
      expect(bucket.get).toHaveBeenCalledTimes(1);
      const [key, options] = bucket.get.mock.calls[0];
      expect(key).toBe(KEY);
      expect(options.range).toEqual({ offset: 2, length: 3 });
      expect(options.onlyIf).toBeInstanceOf(Headers);
      expect(options.onlyIf.get("If-None-Match")).toBe('"etag-1"');
    });

    it("resolves a suffix range against the object size", async () => {
      const bucket = {
        head: vi.fn(),
        get: vi.fn().mockResolvedValue(r2Object("text/plain")),
      };
      mocks.getBucket.mockReturnValue(bucket);

      const response = await call("file.txt", {
        headers: { Range: "bytes=-4" },
      });

      expect(response.status).toBe(206);
      expect(response.headers.get("Content-Range")).toBe("bytes 8-11/12");
      expect(bucket.get.mock.calls[0][1].range).toEqual({ suffix: 4 });
    });

    it("clamps an overlong range to the size R2 reports", async () => {
      const bucket = {
        head: vi.fn(),
        get: vi
          .fn()
          .mockResolvedValue(
            r2Object("text/plain", { range: { offset: 0, length: 12 } }),
          ),
      };
      mocks.getBucket.mockReturnValue(bucket);

      const response = await call("file.txt", {
        headers: { Range: "bytes=0-99" },
      });

      expect(response.status).toBe(206);
      expect(response.headers.get("Content-Range")).toBe("bytes 0-11/12");
    });

    it("serves a whole object with its size and validators", async () => {
      mocks.getBucket.mockReturnValue({
        head: vi.fn(),
        get: vi.fn().mockResolvedValue(r2Object("text/plain")),
      });
      const response = await call("file.txt");
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Length")).toBe("12");
      expect(response.headers.get("ETag")).toBe('"etag-1"');
      expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    });
  });

  describe("304, 412 and 416", () => {
    it("answers 304 when R2 reports the If-None-Match precondition did not pass", async () => {
      // R2 returns the object without a body when `onlyIf` fails.
      const bucket = {
        head: vi.fn(),
        get: vi.fn().mockResolvedValue({ httpEtag: '"etag-1"', size: 12 }),
      };
      mocks.getBucket.mockReturnValue(bucket);

      const response = await call("file.txt", {
        headers: { "If-None-Match": '"etag-1"' },
      });

      expect(response.status).toBe(304);
      expect(response.headers.get("ETag")).toBe('"etag-1"');
      expect(response.headers.get("Cache-Control")).toContain("immutable");
      expect(await response.text()).toBe("");
    });

    it.each(["If-Match", "If-Unmodified-Since"])(
      "answers 412 when R2 reports a failed %s",
      async (header) => {
        mocks.getBucket.mockReturnValue({
          head: vi.fn(),
          get: vi.fn().mockResolvedValue({ httpEtag: '"etag-1"', size: 12 }),
        });
        const response = await call("file.txt", {
          headers: { [header]: '"other"' },
        });
        expect(response.status).toBe(412);
      },
    );

    it.each(["not-a-range", "bytes=-0", "bytes=8-7"])(
      "answers 416 for the malformed range %s using the size from head, without a get",
      async (range) => {
        const bucket = {
          head: vi.fn().mockResolvedValue({ size: 12 }),
          get: vi.fn(),
        };
        mocks.getBucket.mockReturnValue(bucket);

        const response = await call("file.txt", { headers: { Range: range } });

        expect(response.status).toBe(416);
        expect(response.headers.get("Content-Range")).toBe("bytes */12");
        expect(bucket.head).toHaveBeenCalledWith(KEY);
        expect(bucket.get).not.toHaveBeenCalled();
      },
    );

    it("answers 416 when R2 refuses a range past the end", async () => {
      const bucket = {
        head: vi.fn().mockResolvedValue({ size: 12 }),
        get: vi.fn().mockRejectedValue(new Error("not satisfiable (10039)")),
      };
      mocks.getBucket.mockReturnValue(bucket);

      const response = await call("file.txt", {
        headers: { Range: "bytes=12-12" },
      });

      expect(response.status).toBe(416);
      expect(response.headers.get("Content-Range")).toBe("bytes */12");
      expect(bucket.get).toHaveBeenCalledTimes(1);
    });

    it("rethrows an R2 failure on a range that was satisfiable", async () => {
      mocks.getBucket.mockReturnValue({
        head: vi.fn().mockResolvedValue({ size: 12 }),
        get: vi.fn().mockRejectedValue(new Error("R2 is down")),
      });
      await expect(
        call("file.txt", { headers: { Range: "bytes=0-3" } }),
      ).rejects.toThrow("R2 is down");
    });

    it("answers 404 for a missing object", async () => {
      mocks.getBucket.mockReturnValue({
        head: vi.fn(),
        get: vi.fn().mockResolvedValue(null),
      });
      expect((await call("file.txt")).status).toBe(404);
    });
  });

  describe("previews (?w=)", () => {
    function images(output: Promise<unknown> | (() => Promise<unknown>)) {
      const transform = vi.fn();
      const input = vi.fn(() => ({
        transform: transform.mockReturnValue({
          output: vi.fn(() =>
            typeof output === "function" ? output() : output,
          ),
        }),
      }));
      return { binding: { input }, input, transform };
    }

    const scaled = () =>
      Promise.resolve({
        image: () => body([9, 9]),
        contentType: () => "image/webp",
      });

    it("scales a PNG through the Images binding and caches it by key, width and format", async () => {
      dbReturning(PNG_KEY, "pic.png");
      const fake = images(scaled);
      mocks.getEnv.mockReturnValue({ IMAGES: fake.binding });
      mocks.getBucket.mockReturnValue({
        head: vi.fn(),
        get: vi.fn().mockResolvedValue(r2Object("image/png")),
      });

      const response = await call(
        "pic.png",
        { headers: { Accept: "image/avif,image/webp,*/*" } },
        "?w=500",
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("image/webp");
      expect(response.headers.get("Content-Length")).toBeNull();
      expect(fake.transform).toHaveBeenCalledWith({
        width: 640,
        fit: "scale-down",
      });
      const keyRequest = cachePut.mock.calls[0][0] as Request;
      expect(new URL(keyRequest.url).search).toBe("?w=640&f=webp");
      expect(cacheMatch.mock.calls[0][0].url).toBe(keyRequest.url);
    });

    it("serves the original when the transformer fails", async () => {
      dbReturning(PNG_KEY, "pic.png");
      const fake = images(() => Promise.reject(new Error("9412")));
      mocks.getEnv.mockReturnValue({ IMAGES: fake.binding });
      const get = vi.fn().mockImplementation(async () => r2Object("image/png"));
      mocks.getBucket.mockReturnValue({ head: vi.fn(), get });

      const response = await call("pic.png", undefined, "?w=320");

      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("image/png");
      expect(response.headers.get("Content-Length")).toBe("12");
      expect(get).toHaveBeenCalledTimes(2);
    });

    it("leaves GIFs and requests without the binding as the original", async () => {
      dbReturning("attachments/channel-1/attachment-1/a.gif", "a.gif");
      const fake = images(scaled);
      mocks.getEnv.mockReturnValue({ IMAGES: fake.binding });
      mocks.getBucket.mockReturnValue({
        head: vi.fn(),
        get: vi.fn().mockResolvedValue(r2Object("image/gif")),
      });
      const gif = await call("a.gif", undefined, "?w=320");
      expect(gif.headers.get("Content-Type")).toBe("image/gif");
      expect(fake.input).not.toHaveBeenCalled();

      dbReturning(PNG_KEY, "pic.png");
      mocks.getEnv.mockReturnValue({});
      mocks.getBucket.mockReturnValue({
        head: vi.fn(),
        get: vi.fn().mockResolvedValue(r2Object("image/png")),
      });
      const plain = await call("pic.png", undefined, "?w=320");
      expect(plain.headers.get("Content-Type")).toBe("image/png");
    });

    it("ignores ?w= on a ranged request", async () => {
      dbReturning(PNG_KEY, "pic.png");
      const fake = images(scaled);
      mocks.getEnv.mockReturnValue({ IMAGES: fake.binding });
      mocks.getBucket.mockReturnValue({
        head: vi.fn(),
        get: vi
          .fn()
          .mockResolvedValue(
            r2Object("image/png", { range: { offset: 0, length: 4 } }),
          ),
      });
      const response = await call(
        "pic.png",
        { headers: { Range: "bytes=0-3" } },
        "?w=320",
      );
      expect(response.status).toBe(206);
      expect(fake.input).not.toHaveBeenCalled();
    });
  });
});
