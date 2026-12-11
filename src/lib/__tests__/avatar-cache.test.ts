import { describe, expect, it } from "vitest";

import {
  avatarCacheControl,
  isVersionedAvatarPath,
  UNVERSIONED_AVATAR_CACHE_CONTROL,
  VERSIONED_AVATAR_CACHE_CONTROL,
} from "../avatar-cache";

describe("avatar cache policy", () => {
  it("caches a per-upload URL for a year, immutable", () => {
    expect(isVersionedAvatarPath("user-1/up-9.png")).toBe(true);
    expect(avatarCacheControl("user-1/up-9.gif")).toBe(
      VERSIONED_AVATAR_CACHE_CONTROL,
    );
    expect(VERSIONED_AVATAR_CACHE_CONTROL).toContain("max-age=31536000");
    expect(VERSIONED_AVATAR_CACHE_CONTROL).toContain("immutable");
  });

  it("revalidates the legacy key that was reused on update", () => {
    expect(isVersionedAvatarPath("user-1.png")).toBe(false);
    expect(avatarCacheControl("user-1.png")).toBe(
      UNVERSIONED_AVATAR_CACHE_CONTROL,
    );
    expect(UNVERSIONED_AVATAR_CACHE_CONTROL).toContain("must-revalidate");
  });

  it("does not treat odd paths as versioned", () => {
    for (const path of ["", "a/", "/a", "a/b/c.png", "history"]) {
      expect(isVersionedAvatarPath(path), path).toBe(false);
    }
  });
});
