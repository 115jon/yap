import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";

const workers = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  waitUntil: vi.fn(),
}));

vi.mock("cloudflare:workers", () => workers);

import { cacheFetch, cacheGetStrict, cacheSet, cacheSetStrict } from "../cache";

describe("cache writes outlive the response", () => {
  const get = vi.fn();
  const put = vi.fn();

  beforeEach(() => {
    get.mockReset();
    put.mockReset();
    workers.waitUntil.mockReset();
    (env as unknown as Record<string, unknown>).CACHE = { get, put };
  });

  it("hands the put to waitUntil, so ending the response does not drop it", async () => {
    let finishPut!: () => void;
    put.mockReturnValue(
      new Promise<void>((resolve) => {
        finishPut = resolve;
      }),
    );

    const write = cacheSet("k", { a: 1 }, 120);

    expect(put).toHaveBeenCalledWith("k", JSON.stringify({ a: 1 }), {
      expirationTtl: 120,
    });
    expect(workers.waitUntil).toHaveBeenCalledTimes(1);
    // What the runtime holds open is the put itself.
    const held = workers.waitUntil.mock.calls[0][0] as Promise<unknown>;
    let settled = false;
    void held.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    finishPut();
    await held;
    await write;
    expect(settled).toBe(true);
  });

  it("keeps a failed put from rejecting, here or in the runtime", async () => {
    put.mockRejectedValue(new Error("KV unavailable"));

    await expect(cacheSet("k", 1, 60)).resolves.toBeUndefined();
    await expect(
      workers.waitUntil.mock.calls[0][0] as Promise<unknown>,
    ).resolves.toBeUndefined();
  });

  it("cacheFetch answers without waiting for the put, which goes through waitUntil", async () => {
    get.mockResolvedValue(null);
    put.mockReturnValue(new Promise<void>(() => {}));

    const value = await cacheFetch("k", 60, async () => ({ fresh: true }));

    expect(value).toEqual({ fresh: true });
    expect(put).toHaveBeenCalledTimes(1);
    expect(workers.waitUntil).toHaveBeenCalledTimes(1);
  });
});

describe("strict KV access for revocation markers", () => {
  const get = vi.fn();
  const put = vi.fn();

  beforeEach(() => {
    get.mockReset();
    put.mockReset();
    workers.waitUntil.mockReset();
    (env as unknown as Record<string, unknown>).CACHE = { get, put };
  });

  it("reads through, and lets a failed read throw", async () => {
    get.mockResolvedValueOnce({ at: 1 });
    await expect(cacheGetStrict("k")).resolves.toEqual({ at: 1 });
    get.mockRejectedValueOnce(new Error("KV unavailable"));
    await expect(cacheGetStrict("k")).rejects.toThrow("KV unavailable");
  });

  it("fails closed when the KV binding is not there", async () => {
    (env as unknown as Record<string, unknown>).CACHE = undefined;
    await expect(cacheGetStrict("k")).rejects.toThrow();
    await expect(cacheSetStrict("k", 1, 60)).rejects.toThrow();
  });

  it("writes and waits, and lets a failed write throw", async () => {
    put.mockResolvedValueOnce(undefined);
    await expect(cacheSetStrict("k", { a: 1 }, 120)).resolves.toBeUndefined();
    expect(put).toHaveBeenCalledWith("k", JSON.stringify({ a: 1 }), {
      expirationTtl: 120,
    });
    put.mockRejectedValueOnce(new Error("KV unavailable"));
    await expect(cacheSetStrict("k", 1, 60)).rejects.toThrow("KV unavailable");
  });
});
