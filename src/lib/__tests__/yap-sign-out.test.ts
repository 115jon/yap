import { afterEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  order: [] as string[],
  token: "session-token-1" as string | null,
}));

vi.mock("@/lib/desktop-auth", () => ({
  getStoredKovaAuthSessionToken: () => hoisted.token,
  clearDesktopAuthSession: () => {
    hoisted.order.push("clear");
    hoisted.token = null;
  },
  markAuthLogoutIntent: () => {},
}));

vi.mock("@/lib/kova-sign-out", () => ({
  endKovaBrowserSession: async () => {
    hoisted.order.push("kova-browser");
  },
}));

import { signOutToSignIn } from "@/lib/sign-out-to-sign-in";
import { reportSignOutToYap } from "@/lib/yap-sign-out";

afterEach(() => {
  vi.unstubAllGlobals();
  hoisted.order.length = 0;
  hoisted.token = "session-token-1";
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

    signOutToSignIn(signOut);
    await done;

    expect(seen).toEqual(["Bearer session-token-1"]);
    expect(hoisted.order).toEqual(["clear", "yap", "kova-browser", "kova-sdk"]);
  });
});
