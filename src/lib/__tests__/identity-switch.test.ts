import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import {
  noteSignedInUser,
  resetIdentitySwitchForTests,
  type IdentitySwitchEnv,
} from "@/lib/identity-switch";

function env(): IdentitySwitchEnv & {
  reload: Mock<() => void>;
  data: Map<string, string>;
} {
  const data = new Map<string, string>();
  return {
    data,
    reload: vi.fn<() => void>(),
    storage: {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => void data.set(key, value),
    },
  };
}

beforeEach(() => resetIdentitySwitchForTests());

describe("noteSignedInUser", () => {
  it("never reloads for the first user or the same one again", () => {
    const e = env();
    expect(noteSignedInUser("a", e)).toBe(false);
    expect(noteSignedInUser("a", e)).toBe(false);
    expect(e.reload).not.toHaveBeenCalled();
  });

  it("never reloads when the id goes missing", () => {
    const e = env();
    noteSignedInUser("a", e);
    expect(noteSignedInUser(null, e)).toBe(false);
    expect(noteSignedInUser(undefined, e)).toBe(false);
    expect(noteSignedInUser("a", e)).toBe(false);
    expect(e.reload).not.toHaveBeenCalled();
  });

  it("reloads once when a different user replaces the one on screen", () => {
    const e = env();
    noteSignedInUser("a", e);
    expect(noteSignedInUser("b", e)).toBe(true);
    expect(e.reload).toHaveBeenCalledTimes(1);
  });

  it("still reloads when the new user follows a signed-out gap", () => {
    const e = env();
    noteSignedInUser("a", e);
    noteSignedInUser(null, e);
    expect(noteSignedInUser("b", e)).toBe(true);
  });

  it("does not loop: a second switch to the same user within a minute stays", () => {
    const e = env();
    noteSignedInUser("a", e, 1_000);
    expect(noteSignedInUser("b", e, 2_000)).toBe(true);
    // The reloaded page sees a stale id first, then the new one again.
    resetIdentitySwitchForTests();
    noteSignedInUser("a", e, 3_000);
    expect(noteSignedInUser("b", e, 4_000)).toBe(false);
    expect(e.reload).toHaveBeenCalledTimes(1);
  });

  it("reloads again for a later, separate switch", () => {
    const e = env();
    noteSignedInUser("a", e, 0);
    noteSignedInUser("b", e, 1_000);
    noteSignedInUser("a", e, 120_000);
    expect(noteSignedInUser("b", e, 240_000)).toBe(true);
    expect(e.reload).toHaveBeenCalledTimes(3);
  });

  it("does not reload without storage to guard the loop", () => {
    const e = env();
    noteSignedInUser("a", { ...e, storage: null });
    expect(noteSignedInUser("b", { ...e, storage: null })).toBe(false);
    expect(e.reload).not.toHaveBeenCalled();
  });

  it("does not reload when storage throws", () => {
    const e = env();
    const broken: IdentitySwitchEnv = {
      reload: e.reload,
      storage: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {},
      },
    };
    noteSignedInUser("a", broken);
    expect(noteSignedInUser("b", broken)).toBe(false);
    expect(e.reload).not.toHaveBeenCalled();
  });
});
