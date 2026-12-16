// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiPost: vi.fn(),
  /** Stands in for the browser's import of api-client when set. */
  importApiClient: null as null | (() => Promise<unknown>),
}));

vi.mock("@/lib/api-client", () => ({ apiPost: mocks.apiPost }));
// The real loadChunk, around a stand-in import when a test sets one.
vi.mock("@/lib/load-chunk", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/load-chunk")>();
  return {
    ...real,
    loadChunk: (load: () => Promise<unknown>) =>
      real.loadChunk(mocks.importApiClient ?? load),
  };
});

import { issueMediaGrant, verifyMediaCap } from "../media-capability";
import {
  ensureMediaGrant,
  getMediaGrant,
  resetMediaGrantForTests,
  seedMediaGrantForTests,
  signMediaUrl,
} from "../media-grant";
import { KOVA_AUTH_PUBLISHABLE_KEY } from "@/lib/kova-auth-config";
import { ChunkLoadError } from "@/lib/load-chunk";

/** Where the signed-in session's token lives (lib/desktop-auth). */
const SESSION_KEY = `kova-auth:${KOVA_AUTH_PUBLISHABLE_KEY}:session-token`;

const SECRET = "test-secret";
const URL_A = "https://yap.test/api/attachments/c1/a1/f.png";

function signIn(token: string) {
  window.localStorage.setItem(SESSION_KEY, token);
}

function announceToken(token: string | null) {
  window.dispatchEvent(
    new CustomEvent("yap:session-token-change", { detail: token }),
  );
}

beforeEach(() => {
  mocks.apiPost.mockReset();
  mocks.importApiClient = null;
  signIn("session-a");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.localStorage.clear();
  resetMediaGrantForTests();
});

describe("media grant when its chunk fails", () => {
  /** What the grant fetch logged, serialized. */
  function warned(warn: ReturnType<typeof vi.spyOn>): string {
    return JSON.stringify(warn.mock.calls);
  }

  it("treats a rejected import as before: logged, no grant, no retry for 30 s", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const load = vi.fn(() =>
      Promise.reject(
        new TypeError("Failed to fetch dynamically imported module"),
      ),
    );
    mocks.importApiClient = load;

    await expect(ensureMediaGrant()).resolves.toBeNull();
    await expect(ensureMediaGrant()).resolves.toBeNull();

    expect(load).toHaveBeenCalledTimes(1);
    expect(mocks.apiPost).not.toHaveBeenCalled();
    expect(warned(warn)).toContain("Could not fetch a media grant");
    expect(warned(warn)).toContain(
      "Failed to fetch dynamically imported module",
    );
  });

  it("reports a module that resolved to nothing as a ChunkLoadError on the same path", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const load = vi.fn(() => Promise.resolve(undefined));
    mocks.importApiClient = load;

    await expect(ensureMediaGrant()).resolves.toBeNull();
    await expect(ensureMediaGrant()).resolves.toBeNull();

    expect(load).toHaveBeenCalledTimes(1);
    expect(mocks.apiPost).not.toHaveBeenCalled();
    expect(warned(warn)).toContain("Could not fetch a media grant");
    expect(warned(warn)).toContain(new ChunkLoadError().message);
  });
});

describe("media grant", () => {
  it("is fetched with the session and stored without the token", async () => {
    mocks.apiPost.mockResolvedValue(
      issueMediaGrant(SECRET, "user-1", Date.now()),
    );

    const grant = await ensureMediaGrant();

    expect(mocks.apiPost).toHaveBeenCalledWith("/api/media/grant", {});
    expect(grant).toMatchObject({ userId: "user-1" });
    const stored = window.localStorage.getItem("yap:media-grant") ?? "";
    expect(stored).toContain("user-1");
    expect(stored).not.toContain("session-a");
  });

  it("counts its lifetime from the server's clock, not this device's", async () => {
    const serverNow = Date.UTC(2026, 10, 13, 12, 0, 0);
    // This device's clock runs eight hours ahead of the server's.
    vi.useFakeTimers({ now: serverNow + 8 * 3600_000 });
    mocks.apiPost.mockResolvedValue(
      issueMediaGrant(SECRET, "user-1", serverNow),
    );

    await ensureMediaGrant();

    expect(getMediaGrant()).not.toBeNull();
    const signed = signMediaUrl(new URL(URL_A));
    expect(
      verifyMediaCap(
        signed?.searchParams.get("cap") ?? "",
        signed as URL,
        SECRET,
        serverNow,
      ),
    ).toMatchObject({ ok: true });
  });

  it("is refreshed in the background once under two hours remain", async () => {
    const now = Date.now();
    seedMediaGrantForTests(
      { ...issueMediaGrant(SECRET, "user-1", now), issuedAt: now },
      "session-a",
      now - 3 * 3600_000,
    );
    mocks.apiPost.mockReturnValue(new Promise(() => undefined));

    expect(getMediaGrant()).not.toBeNull();

    await vi.waitFor(() => expect(mocks.apiPost).toHaveBeenCalledTimes(1));
  });

  it("waits after a failure before asking again", async () => {
    mocks.apiPost.mockRejectedValue(new Error("503"));

    await ensureMediaGrant();
    await ensureMediaGrant();

    expect(mocks.apiPost).toHaveBeenCalledTimes(1);
  });

  it("is forgotten on sign-out", () => {
    seedMediaGrantForTests(
      issueMediaGrant(SECRET, "user-1", Date.now()),
      "session-a",
    );
    expect(getMediaGrant()).not.toBeNull();

    window.localStorage.removeItem(SESSION_KEY);
    announceToken(null);

    expect(window.localStorage.getItem("yap:media-grant")).toBeNull();
    expect(getMediaGrant()).toBeNull();
  });

  it("is never used for another session", () => {
    seedMediaGrantForTests(
      issueMediaGrant(SECRET, "user-1", Date.now()),
      "session-a",
    );
    mocks.apiPost.mockReturnValue(new Promise(() => undefined));

    window.localStorage.setItem(SESSION_KEY, "session-b");

    expect(getMediaGrant()).toBeNull();
    expect(signMediaUrl(new URL(URL_A))).toBeNull();
  });

  it("keeps a signed URL across a refresh for the same user", () => {
    const now = Date.now();
    seedMediaGrantForTests(
      issueMediaGrant(SECRET, "user-1", now),
      "session-a",
      now,
    );
    const first = signMediaUrl(new URL(URL_A), now)?.toString();

    seedMediaGrantForTests(
      issueMediaGrant(SECRET, "user-1", now + 3 * 3600_000),
      "session-a",
      now,
    );

    expect(signMediaUrl(new URL(URL_A), now)?.toString()).toBe(first);
  });

  it("signs again once a cached URL nears its own expiry", () => {
    const now = Date.now();
    const grant = issueMediaGrant(SECRET, "user-1", now);
    seedMediaGrantForTests(grant, "session-a", now);
    const first = signMediaUrl(new URL(URL_A), now)?.toString();
    mocks.apiPost.mockReturnValue(new Promise(() => undefined));

    const later = grant.expiresAt - 20 * 60_000;
    seedMediaGrantForTests(
      issueMediaGrant(SECRET, "user-1", later),
      "session-a",
      later,
    );

    expect(signMediaUrl(new URL(URL_A), later)?.toString()).not.toBe(first);
  });
});
