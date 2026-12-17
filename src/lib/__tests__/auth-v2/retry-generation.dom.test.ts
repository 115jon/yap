// @vitest-environment jsdom

/**
 * A request refused with a 401 is sent once more with the bearer recovery
 * found, only under the account generation it was first sent in. Another tab
 * can sign out and sign the same user in again while recovery runs: the
 * bearer then names the same user, but the generation is new, and the
 * request is not this generation's to replay.
 */

import { beforeEach, expect, it, vi } from "vitest";

const recovery = vi.hoisted(() => ({
  answer: async (): Promise<string | null> => null,
}));

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_retry_generation",
  getKovaAuthUrl: () => window.location.origin,
}));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform")>()),
  apiUrl: (path: string) => path,
  getApiBaseUrl: () => window.location.origin,
}));
vi.mock("@/lib/app-session-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../app-session-recovery")>()),
  recoverAppSession: () => recovery.answer(),
}));

import { apiPatch } from "@/lib/api-client";
import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import { UnverifiedSessionError } from "@/lib/auth-verdict";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import { fetchSocketProtocols } from "@/lib/voice/socket-ticket-client";
import { inspectFetch } from "./legacy-baseline";

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  expect(await acceptExplicitSignIn("tok_a", "user-a")).toBe(true);
});

/** Another tab signed out, then the same user signed in again with `token`. */
function sameUserSignsInAgainElsewhere(token: string) {
  const current = readAuthState()!;
  localStorage.setItem(
    "yap:auth",
    JSON.stringify({
      state: "signed-in",
      token,
      userId: "user-a",
      rev: current.rev + 2,
      nonce: crypto.randomUUID(),
      epoch: current.rev + 2,
      at: Date.now(),
    }),
  );
  return readAuthState();
}

it.each([
  [
    "a voice ticket",
    "/api/voice/socket-ticket",
    () => fetchSocketProtocols({ audience: "global" }),
  ],
  [
    "an API request",
    "/api/users/me",
    () => apiPatch("/api/users/me", { status: "busy" }),
  ],
])(
  "doesn't send %s again under a new sign-in of the same user (see docs/auth.md I2)",
  async (_, path, send) => {
    const bearers: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const { path: sentTo, bearer } = inspectFetch(input, init);
        if (sentTo !== path) return Response.json({});
        bearers.push(bearer);
        return bearer === "tok_b"
          ? Response.json({ ticket: "replayed" })
          : Response.json(null, { status: 401 });
      }),
    );
    recovery.answer = async () => {
      expect(sameUserSignsInAgainElsewhere("tok_b")).toMatchObject({
        state: "signed-in",
        token: "tok_b",
        userId: "user-a",
      });
      return "tok_b";
    };

    // Refused under the generation it was sent in, and not replayed.
    await expect(send()).rejects.toBeInstanceOf(UnverifiedSessionError);
    expect(bearers).toEqual(["tok_a"]);
    vi.unstubAllGlobals();
  },
);
