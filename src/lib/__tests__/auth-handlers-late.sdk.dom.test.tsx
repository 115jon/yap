// @vitest-environment jsdom

/**
 * The SDK's attempt handlers (auth-code-exchange.ts) load after the first
 * paint (app-auth-provider.tsx). A return from the sign-in page can land
 * first: its exchange waits for them and completes. Only handlers that can't
 * load refuse it.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const PK = "pk_live_handlers_late";

const chunks = vi.hoisted(() => ({
  fail: false,
  gate: null as Promise<void> | null,
}));

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_handlers_late",
  getKovaAuthUrl: () => "https://auth.test",
  getKovaAuthConfig: () => ({
    authUrl: "https://auth.test",
    publishableKey: "pk_live_handlers_late",
  }),
}));
vi.mock("@/lib/load-chunk", async (importOriginal) => {
  const real = await importOriginal<typeof import("../load-chunk")>();
  return {
    ...real,
    loadChunk: async <T,>(load: () => Promise<T>): Promise<T> => {
      if (chunks.gate) await chunks.gate;
      if (chunks.fail) throw new real.ChunkLoadError();
      return real.loadChunk(load);
    },
  };
});

vi.mock("@/lib/sign-out-refused", () => ({ sayNotSignedOut: vi.fn() }));

import { AppAuthProvider } from "@/lib/app-auth-provider";
import {
  beginAuthCodeExchangeForTests,
  beginKovaAttempt,
  getAuthExchangeStatus,
  resetAuthCodeExchangeForTests,
} from "@/lib/auth-code-exchange";
import { readAuthState, resetAuthStateForTests } from "@/lib/auth-state";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import { sayNotSignedOut } from "@/lib/sign-out-refused";
import { useAuth, useKovaAuth } from "@kova/react";

/** Holds the exchange's answer back while set. */
let answerGate: Promise<void> | null = null;

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.endsWith("/exchange-code")) {
    if (answerGate) await answerGate;
    return Response.json({ sessionToken: "tok_new", userId: "user-1" });
  }
  if (url.endsWith("/session-token")) return Response.json({}, { status: 401 });
  return Response.json(null);
});

function exchangeCalls() {
  return fetchMock.mock.calls.filter(([input]) =>
    String(input instanceof Request ? input.url : input).endsWith(
      "/exchange-code",
    ),
  );
}

function ErrorProbe() {
  return <output data-testid="error">{useKovaAuth().authError}</output>;
}

let openGate = () => {};

/** Lets `ms` pass, on the fake clock when one is installed. */
function elapse(ms: number) {
  return act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ms);
    else await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetAuthStateForTests();
  resetAuthCodeExchangeForTests();
  chunks.fail = false;
  chunks.gate = null;
  answerGate = null;
  fetchMock.mockClear();
  vi.mocked(sayNotSignedOut).mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  openGate();
  resetAuthCodeExchangeForTests();
  vi.unstubAllGlobals();
});

/** Leaves for the sign-in page, then comes back with a code before the handlers load. */
async function returnBeforeHandlersLoad() {
  localStorage.setItem(
    `kova-auth:${PK}:pending-states`,
    JSON.stringify([{ state: "st1", createdAt: Date.now() }]),
  );
  expect(await beginKovaAttempt("outbound", "st1")).toBeInstanceOf(AbortSignal);
  window.history.replaceState(
    {},
    "",
    "/sign-in?redirect_url=%2Fchat&kova_auth_code=code1&state=st1",
  );
  beginAuthCodeExchangeForTests();
  chunks.gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  render(
    <AppAuthProvider>
      <ErrorProbe />
    </AppAuthProvider>,
  );
  await elapse(20);
}

it("waits for the handlers and completes the exchange", async () => {
  await returnBeforeHandlersLoad();
  expect(exchangeCalls()).toHaveLength(0);
  expect(getAuthExchangeStatus()).toBe("pending");
  expect(screen.getByTestId("error")).toHaveTextContent("");

  await act(async () => openGate());

  await waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
  expect(exchangeCalls()).toHaveLength(1);
  expect(readAuthState()).toMatchObject({
    state: "signed-in",
    token: "tok_new",
    userId: "user-1",
  });
  expect(screen.getByTestId("error")).toHaveTextContent("");
});

it("refuses the exchange, and spends no code, only when the handlers can't load", async () => {
  await returnBeforeHandlersLoad();
  chunks.fail = true;

  await act(async () => openGate());

  await waitFor(() => expect(getAuthExchangeStatus()).toBe("failed"));
  expect(exchangeCalls()).toHaveLength(0);
  expect(readAuthState()?.state).not.toBe("signed-in");
});

it("gives the answer a full budget from when the handlers take the code (see docs/auth.md I5)", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let answer = () => {};
  answerGate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await returnBeforeHandlersLoad();
  await elapse(13_000);
  expect(getAuthExchangeStatus()).toBe("pending");

  // The handlers land at 13 s and post the code.
  await act(async () => openGate());
  await vi.waitFor(() => expect(exchangeCalls()).toHaveLength(1));

  // The answer comes at 15.5 s, past the budget the return started with.
  await elapse(2_500);
  expect(getAuthExchangeStatus()).toBe("pending");
  await act(async () => answer());

  await vi.waitFor(() => expect(getAuthExchangeStatus()).toBe("succeeded"));
  expect(readAuthState()).toMatchObject({
    state: "signed-in",
    token: "tok_new",
    userId: "user-1",
  });
  expect(screen.getByTestId("error")).toHaveTextContent("");
});

it("fails a return whose handlers land after its budget, spends no code, and lets sign-in start again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await returnBeforeHandlersLoad();
  await elapse(15_000);
  expect(getAuthExchangeStatus()).toBe("failed");

  await act(async () => openGate());
  await elapse(100);
  await elapse(100);

  expect(exchangeCalls()).toHaveLength(0);
  expect(getAuthExchangeStatus()).toBe("failed");
  expect(readAuthState()?.state).not.toBe("signed-in");
  expect(await beginKovaAttempt("outbound", "st2")).toBeInstanceOf(AbortSignal);
});

function SignOutButton() {
  const { signOut } = useAuth();
  return (
    <button type="button" onClick={() => void signOut(false)}>
      Sign out
    </button>
  );
}

it("says a sign-out didn't happen when the handlers can't load", async () => {
  expect(await acceptExplicitSignIn("tok_a", "user-1")).toBe(true);
  chunks.fail = true;
  render(
    <AppAuthProvider>
      <SignOutButton />
    </AppAuthProvider>,
  );

  await act(async () =>
    screen.getByRole("button", { name: "Sign out" }).click(),
  );

  await waitFor(() => expect(sayNotSignedOut).toHaveBeenCalledOnce());
  expect(readAuthState()).toMatchObject({ state: "signed-in", token: "tok_a" });
});
