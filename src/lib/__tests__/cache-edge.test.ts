import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cacheFetch,
  cacheGet,
  cacheGetMany,
  KV_EDGE_CACHE_SECONDS,
  kvJsonReadOptions,
} from "../cache";

describe("KV edge cache reads", () => {
  const get = vi.fn();
  const put = vi.fn();

  beforeEach(() => {
    get.mockReset();
    put.mockReset();
    put.mockResolvedValue(undefined);
    (env as unknown as Record<string, unknown>).CACHE = { get, put };
  });

  afterEach(() => {
    delete (env as unknown as Record<string, unknown>).CACHE;
  });

  it("uses KV's 60 s minimum, and only when asked", () => {
    expect(KV_EDGE_CACHE_SECONDS).toBe(60);
    expect(kvJsonReadOptions()).toEqual({ type: "json" });
    expect(kvJsonReadOptions({ edgeCache: false })).toEqual({ type: "json" });
    expect(kvJsonReadOptions({ edgeCache: true })).toEqual({
      type: "json",
      cacheTtl: 60,
    });
  });

  it("cacheGet and cacheGetMany read straight from KV unless told otherwise", async () => {
    get.mockResolvedValue({ a: 1 });
    await cacheGet("k");
    expect(get).toHaveBeenLastCalledWith("k", { type: "json" });

    await cacheGet("k", { edgeCache: true });
    expect(get).toHaveBeenLastCalledWith("k", { type: "json", cacheTtl: 60 });

    get.mockResolvedValue(new Map([["a", 1]]));
    await cacheGetMany(["a"], { edgeCache: true });
    expect(get).toHaveBeenLastCalledWith(["a"], {
      type: "json",
      cacheTtl: 60,
    });
  });

  it("cacheFetch never reads through the edge cache by default, whatever the TTL", async () => {
    // Servers, channels, members and soundboard (TTL 120-300 s) are edited
    // and re-read at once: they must see their own writes.
    get.mockResolvedValue({ hit: true });
    for (const ttl of [60, 120, 300, 600]) {
      get.mockClear();
      await cacheFetch("k", ttl, async () => ({}));
      expect(get).toHaveBeenCalledWith("k", { type: "json" });
    }
  });

  it("cacheFetch reads through the edge cache only when asked, and confirms a miss against the store", async () => {
    get.mockResolvedValue(null);
    const fetcher = vi.fn(async () => ({ fresh: true }));
    const result = await cacheFetch("k", 300, fetcher, { edgeCache: true });
    expect(result).toEqual({ fresh: true });
    // First read may be edge-cached; the re-check inside the flight is not.
    expect(get.mock.calls[0][1]).toEqual({ type: "json", cacheTtl: 60 });
    expect(get.mock.calls[1][1]).toEqual({ type: "json" });
  });
});
