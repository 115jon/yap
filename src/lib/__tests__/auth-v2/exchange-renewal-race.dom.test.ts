// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import {
  authKey,
  firstToken,
  inspectFetch,
  loadAuthTab,
  publishableKey,
  readAuthRecord,
  secondToken,
} from "./legacy-baseline";
import { installTwoTabs } from "./two-tabs";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: publishableKey,
  getKovaAuthUrl: () => window.location.origin,
  getKovaAuthConfig: () => ({
    publishableKey,
    authUrl: window.location.origin,
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("takes an exchange answer over a renewed expiry that lands between its read and the lock", async () => {
  const harness = installTwoTabs();
  const requests: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      requests.push(inspectFetch(input, init));
      return Response.json(null);
    }),
  );
  const tab = await loadAuthTab(
    harness,
    "first",
    () => import("../../auth-code-exchange"),
  );
  const gate = tab.features!;
  expect(
    await harness.run("first", () => tab.signIn(firstToken, "user-first")),
  ).toBe(true);
  expect(
    await harness.run("first", () => gate.beginKovaAttempt("outbound", "st1")),
  ).toBeInstanceOf(AbortSignal);
  harness.run("first", () => gate.beginAuthCodeExchangeForTests());
  const owner = await harness.run("first", () =>
    gate.beginKovaAttempt("exchange", "st1"),
  );
  expect(owner).toBeInstanceOf(AbortSignal);

  // Another tab renews the same account's expiry right after this tab reads
  // the record, before it takes the lock to write.
  const before = readAuthRecord()!;
  harness.pauseAt(
    { tab: "first", operation: "getItem", key: authKey, edge: "after" },
    () =>
      harness.run("second", () =>
        localStorage.setItem(
          authKey,
          JSON.stringify({
            ...JSON.parse(localStorage.getItem(authKey)!),
            rev: before.rev + 1,
            nonce: "renewed-elsewhere",
            expiresAt: Date.now() + 3_600_000,
          }),
        ),
      ),
  );

  expect(
    await harness.run("first", () =>
      gate.persistKovaToken(secondToken, {
        kind: "exchange",
        signal: owner as AbortSignal,
        userId: "user-first",
      }),
    ),
  ).toBe(true);

  expect(readAuthRecord()).toMatchObject({
    state: "signed-in",
    token: secondToken,
    rev: before.rev + 2,
  });
  expect(harness.run("first", () => gate.getAuthExchangeStatus())).toBe(
    "succeeded",
  );
  // Nothing went out to end the session this answer made.
  expect(requests.filter(({ path }) => /revoke|sign-out/.test(path))).toEqual(
    [],
  );
});
