// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ order: [] as string[] }));

vi.mock("@/lib/kova-sign-out", () => ({
  endKovaBrowserSession: async () => {
    hoisted.order.push("kova-browser");
  },
}));

import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import { signOutToSignIn } from "@/lib/sign-out-to-sign-in";
import { reportSignOutToYap } from "@/lib/yap-sign-out";

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  expect(await acceptExplicitSignIn("session-token-1", "user-1")).toBe(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  hoisted.order.length = 0;
});

describe("reportSignOutToYap", () => {
  it("posts the session token as the bearer", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    await reportSignOutToYap("session-token-1");

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/auth\/sign-out$/);
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer session-token-1",
    );
  });

  it("does nothing without a token", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    await reportSignOutToYap(null);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws when Yap cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      }),
    );
    await expect(
      reportSignOutToYap("session-token-1"),
    ).resolves.toBeUndefined();
  });
});

describe("signOutToSignIn", () => {
  it("tells Yap first, with the token read before it is cleared, and signs out even if Yap fails", async () => {
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get("authorization") ?? "none");
        // The sign-out is on record before Yap is told, token still in it.
        hoisted.order.push(`record:${readAuthState()?.state}`);
        hoisted.order.push("yap");
        throw new TypeError("offline");
      }),
    );
    const signOut = vi.fn(async () => {
      hoisted.order.push("kova-sdk");
    });
    const done = new Promise<void>((resolve) => {
      signOut.mockImplementationOnce(async () => {
        hoisted.order.push("kova-sdk");
        resolve();
      });
    });

    const replace = vi.fn();
    vi.stubGlobal("location", { ...window.location, replace });

    signOutToSignIn(signOut);
    await done;
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));

    expect(seen).toEqual(["Bearer session-token-1"]);
    expect(hoisted.order).toEqual([
      "record:signing-out",
      "yap",
      "kova-browser",
      "kova-sdk",
    ]);
  });
});
