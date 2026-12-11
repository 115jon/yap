import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireChannelAccess: vi.fn() }));

vi.mock("@/lib/require-channel-access", () => ({
  requireChannelAccess: mocks.requireChannelAccess,
}));

import {
  clearMediaAccessMemo,
  MEDIA_ACCESS_MEMO_MS,
  requireMediaChannelAccess,
} from "../media-channel-access";

const denied = () =>
  Response.json(
    { error: "Channel not found or access denied" },
    { status: 403 },
  );

describe("requireMediaChannelAccess", () => {
  beforeEach(() => {
    clearMediaAccessMemo();
    mocks.requireChannelAccess.mockReset();
  });

  it("asks once for requests of one user and channel that arrive together", async () => {
    mocks.requireChannelAccess.mockResolvedValue({ serverId: "s1" });
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        requireMediaChannelAccess("u1", "c1", 1000),
      ),
    );
    expect(mocks.requireChannelAccess).toHaveBeenCalledTimes(1);
    expect(results.every((r) => !(r instanceof Response))).toBe(true);
  });

  it("remembers an allow for a few seconds, then asks again", async () => {
    mocks.requireChannelAccess.mockResolvedValue({ serverId: "s1" });
    await requireMediaChannelAccess("u1", "c1", 1000);
    await requireMediaChannelAccess(
      "u1",
      "c1",
      1000 + MEDIA_ACCESS_MEMO_MS - 1,
    );
    expect(mocks.requireChannelAccess).toHaveBeenCalledTimes(1);
    await requireMediaChannelAccess("u1", "c1", 1000 + MEDIA_ACCESS_MEMO_MS);
    expect(mocks.requireChannelAccess).toHaveBeenCalledTimes(2);
  });

  it("keeps users and channels apart", async () => {
    mocks.requireChannelAccess.mockResolvedValue({ serverId: "s1" });
    await requireMediaChannelAccess("u1", "c1", 1000);
    await requireMediaChannelAccess("u2", "c1", 1000);
    await requireMediaChannelAccess("u1", "c2", 1000);
    expect(mocks.requireChannelAccess).toHaveBeenCalledTimes(3);
  });

  it("never remembers a denial, and gives each caller its own 403", async () => {
    mocks.requireChannelAccess.mockImplementation(async () => denied());
    const [a, b] = await Promise.all([
      requireMediaChannelAccess("u1", "c1", 1000),
      requireMediaChannelAccess("u1", "c1", 1000),
    ]);
    expect(a).toBeInstanceOf(Response);
    expect(b).toBeInstanceOf(Response);
    expect(a).not.toBe(b);
    expect((a as Response).status).toBe(403);
    // Both bodies can be read.
    await expect((a as Response).json()).resolves.toEqual({
      error: "Channel not found or access denied",
    });
    await expect((b as Response).json()).resolves.toEqual({
      error: "Channel not found or access denied",
    });

    // The user is added a moment later: the next request sees it.
    mocks.requireChannelAccess.mockResolvedValue({ serverId: "s1" });
    const after = await requireMediaChannelAccess("u1", "c1", 1001);
    expect(after).toEqual({ serverId: "s1" });
  });
});
