import { describe, expect, it, vi } from "vitest";

import {
  accessEventServerId,
  isAccessChangingEvent,
  ServerAccessCache,
} from "../access-cache";

function members(answer: Record<string, boolean>) {
  return vi.fn(async (ids: string[]) => {
    const out = new Map<string, boolean>();
    for (const id of ids) if (id in answer) out.set(id, answer[id]);
    return out as ReadonlyMap<string, boolean>;
  });
}

describe("ServerAccessCache", () => {
  it("answers repeat reads from memory", async () => {
    const cache = new ServerAccessCache();
    const load = members({ a: true, b: false });
    await cache.memberships("s1", ["a", "b"], load);
    const again = await cache.memberships("s1", ["a", "b"], load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(again.get("a")).toBe(true);
    expect(again.get("b")).toBe(false);
  });

  it("reads only the users it has not got", async () => {
    const cache = new ServerAccessCache();
    const load = members({ a: true, b: true });
    await cache.memberships("s1", ["a"], load);
    await cache.memberships("s1", ["a", "b"], load);
    expect(load).toHaveBeenLastCalledWith(["b"]);
  });

  it("forgets after the TTL", async () => {
    let now = 0;
    const cache = new ServerAccessCache(30_000, () => now);
    const load = members({ a: true });
    await cache.memberships("s1", ["a"], load);
    now = 29_999;
    await cache.memberships("s1", ["a"], load);
    expect(load).toHaveBeenCalledTimes(1);
    now = 30_000;
    await cache.memberships("s1", ["a"], load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("sees a role change once the server is invalidated", async () => {
    const cache = new ServerAccessCache();
    let permissions = 256;
    const load = vi.fn(async (ids: string[]) => {
      const out = new Map<string, { kind: "allowed"; permissions: number }>();
      for (const id of ids) out.set(id, { kind: "allowed", permissions });
      return out;
    });
    const first = await cache.channelAccess("s1", "c1", ["a"], load);
    expect(first.get("a")).toEqual({ kind: "allowed", permissions: 256 });

    permissions = 0; // a role edit, not yet heard
    const stale = await cache.channelAccess("s1", "c1", ["a"], load);
    expect(stale.get("a")).toEqual({ kind: "allowed", permissions: 256 });

    cache.invalidateServer("s1"); // ACCESS_INVALIDATE arrives
    const fresh = await cache.channelAccess("s1", "c1", ["a"], load);
    expect(fresh.get("a")).toEqual({ kind: "allowed", permissions: 0 });
  });

  it("does not store a read that an invalidation overtook", async () => {
    const cache = new ServerAccessCache();
    let release: () => void = () => {};
    const slow = vi.fn(
      (ids: string[]) =>
        new Promise<ReadonlyMap<string, boolean>>((resolve) => {
          release = () => resolve(new Map(ids.map((id) => [id, true])));
        }),
    );
    const pending = cache.memberships("s1", ["a"], slow);
    cache.invalidateServer("s1"); // the member left while D1 was answering
    release();
    await pending;

    const load = members({ a: false });
    const after = await cache.memberships("s1", ["a"], load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(after.get("a")).toBe(false);
  });

  it("does not cache errors or decisions without permissions", async () => {
    const cache = new ServerAccessCache();
    const load = vi.fn(
      async (ids: string[]) =>
        new Map(
          ids.map((id) => [id, { kind: "error" as const }]),
        ) as ReadonlyMap<string, { kind: "error" }>,
    );
    await cache.channelAccess("s1", "c1", ["a"], load);
    await cache.channelAccess("s1", "c1", ["a"], load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("invalidates one server without touching another", async () => {
    const cache = new ServerAccessCache();
    const load = members({ a: true });
    await cache.memberships("s1", ["a"], load);
    await cache.memberships("s2", ["a"], load);
    cache.invalidateServer("s1");
    await cache.memberships("s1", ["a"], load);
    await cache.memberships("s2", ["a"], load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("invalidateAll drops every server", async () => {
    const cache = new ServerAccessCache();
    const load = members({ a: true });
    await cache.memberships("s1", ["a"], load);
    cache.invalidateAll();
    await cache.memberships("s1", ["a"], load);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("access events", () => {
  it("names the events that change who may see what", () => {
    for (const event of [
      "GUILD_MEMBER_ADD",
      "GUILD_MEMBER_REMOVE",
      "GUILD_MEMBER_UPDATE",
      "GUILD_DELETE",
      "CHANNEL_UPDATE",
      "CHANNEL_DELETE",
      "ACCESS_INVALIDATE",
    ]) {
      expect(isAccessChangingEvent(event)).toBe(true);
    }
    expect(isAccessChangingEvent("MESSAGE_CREATE")).toBe(false);
  });

  it("finds the server from the target or the payload", () => {
    expect(accessEventServerId({ event: "X", server_id: "s1", data: {} })).toBe(
      "s1",
    );
    expect(
      accessEventServerId({
        event: "GUILD_MEMBER_REMOVE",
        data: { server_id: "s2" },
      }),
    ).toBe("s2");
    expect(
      accessEventServerId({ event: "GUILD_DELETE", data: { id: "s3" } }),
    ).toBe("s3");
    expect(accessEventServerId({ event: "CHANNEL_UPDATE", data: null })).toBe(
      null,
    );
  });
});
