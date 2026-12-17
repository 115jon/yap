// @vitest-environment jsdom

import { KovaAuthProvider, useAuth, useSignIn } from "@kova/react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  firstToken,
  inspectFetch,
  loadAuthTab,
  publishableKey,
  secondToken,
} from "./legacy-baseline";
import { deferred, installTwoTabs } from "./two-tabs";

vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: publishableKey,
  getKovaAuthUrl: () => window.location.origin,
}));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform")>()),
  apiUrl: (path: string) => path,
}));
const compression = vi.hoisted(() => ({
  run: vi.fn<(file: File) => Promise<File>>(),
}));
vi.mock("@/lib/image-compress", () => ({
  compressImageForUpload: compression.run,
}));

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  compression.run.mockReset();
});

function BeginOAuth() {
  const { signIn } = useSignIn();
  return (
    <button
      type="button"
      onClick={() =>
        void signIn
          .social({ provider: "oidc", callbackURL: "/sign-in" })
          .catch(() => {})
      }
    >
      Start sign-in
    </button>
  );
}

it("rejects a real OAuth return when logout and the outbound attempt share a clock tick (see docs/auth.md I5)", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10_000);
  const harness = installTwoTabs();
  const outbound = await loadAuthTab(harness, "first");
  const other = await loadAuthTab(harness, "second");
  expect(
    await harness.run("first", () => outbound.signIn(firstToken, "user-first")),
  ).toBe(true);
  const returned = deferred<Response>();
  const exchangeStarted = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const { path } = inspectFetch(input, init);
      if (path === "/auth/exchange-code") {
        exchangeStarted();
        return returned.promise;
      }
      return Response.json(null);
    }),
  );
  const config = { authUrl: window.location.origin, publishableKey };
  const outboundGate = await harness.run(
    "first",
    () => import("../../auth-code-exchange"),
  );
  const starting = harness.run("first", () =>
    render(
      <KovaAuthProvider
        {...config}
        initialSessionToken={firstToken}
        persist={outboundGate.persistKovaToken}
        attemptStart={outboundGate.beginKovaAttempt}
      >
        <BeginOAuth />
      </KovaAuthProvider>,
    ),
  );
  await harness.run("first", () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start sign-in" }));
    }),
  );
  // Read the state that the real outbound SDK action emitted. Returning to
  // the document below simulates the provider redirect, without a provider.
  const stateKey = `kova-auth:${publishableKey}:pending-states`;
  const pending = harness.run(
    "first",
    () =>
      JSON.parse(localStorage.getItem(stateKey) ?? "[]") as Array<{
        state: string;
        createdAt: number;
      }>,
  );
  expect(pending[0]).toMatchObject({
    state: expect.any(String),
    createdAt: Date.now(),
  });
  starting.unmount();
  await harness.run("second", () => other.desktop.markAuthLogoutIntent());

  const search = new URLSearchParams({
    kova_auth_code: "callback-code",
    state: pending[0]!.state,
  });
  window.history.replaceState({}, "", `/sign-in?${search}`);
  const callback = await loadAuthTab(harness, "first");
  const gate = await harness.run(
    "first",
    () => import("../../auth-code-exchange"),
  );
  const provider = {
    persist: gate.persistKovaToken,
    attemptStart: gate.beginKovaAttempt,
  };
  const restored = harness.run("first", () =>
    render(
      <KovaAuthProvider {...config} {...provider}>
        <div />
      </KovaAuthProvider>,
    ),
  );
  try {
    // The record holds no attempt for this return: the code is never spent.
    await waitFor(() =>
      expect(harness.run("first", () => gate.getAuthExchangeStatus())).toBe(
        "failed",
      ),
    );
    await harness.run("first", () =>
      act(async () => {
        returned.resolve(Response.json({ sessionToken: secondToken }));
      }),
    );
    expect(exchangeStarted).not.toHaveBeenCalled();
    expect(
      harness.run("first", () =>
        callback.desktop.getStoredKovaAuthSessionToken(),
      ),
    ).toBeNull();
    expect(
      harness.run("first", () => callback.recovery.getAppSessionState()),
    ).toBe("signed-out");
  } finally {
    restored.unmount();
    gate.resetAuthCodeExchangeForTests?.();
  }
});

it("drops an attachment prepared by the old account while compression is pending (see docs/auth.md I2)", async () => {
  const harness = installTwoTabs();
  const first = await loadAuthTab(
    harness,
    "first",
    () => import("@/components/chat/useMessageInput"),
  );
  const second = await loadAuthTab(harness, "second");
  expect(
    await harness.run("first", () => first.signIn(firstToken, "user-first")),
  ).toBe(true);
  const file = new File(["attachment"], "note.txt", { type: "text/plain" });
  const compressed = deferred<File>();
  compression.run.mockReturnValue(compressed.promise);
  const uploads: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = inspectFetch(input, init);
      if (request.path.endsWith("/messages/upload")) {
        uploads.push(request);
        return Response.json({
          id: "attachment",
          file_url: "/attachment",
          file_name: file.name,
          file_size: file.size,
        });
      }
      return Response.json([]);
    }),
  );
  const { useMessageInput } = first.features!;
  const hook = harness.run("first", () =>
    renderHook(() =>
      useMessageInput({
        channelId: "channel",
        onSend: () => {},
        onTyping: () => {},
      }),
    ),
  );
  const uploading = harness.run("first", () =>
    hook.result.current.handleFileUpload([file]),
  );
  expect(compression.run).toHaveBeenCalledExactlyOnceWith(file);
  expect(
    await harness.run("second", () =>
      second.signIn(secondToken, "user-second"),
    ),
  ).toBe(true);
  harness.run("first", () => first.verify(secondToken, "user-second"));
  await harness.run("first", () =>
    act(async () => {
      compressed.resolve(file);
      await uploading;
    }),
  );

  expect(uploads).toEqual([]);
});

function SdkSignOut({
  started,
}: {
  started: (pending: Promise<void>) => void;
}) {
  const { isLoaded, signOut } = useAuth();
  return (
    <button
      type="button"
      disabled={!isLoaded}
      onClick={() => started(signOut("/sign-in"))}
    >
      End session
    </button>
  );
}

it("drops the SDK cookie sign-out step when bearer revocation finishes under a newer account", async () => {
  const harness = installTwoTabs();
  const first = await loadAuthTab(harness, "first");
  const second = await loadAuthTab(harness, "second");
  expect(
    await harness.run("first", () => first.signIn(firstToken, "user-first")),
  ).toBe(true);
  const revoke = deferred<Response>();
  const started = vi.fn<(pending: Promise<void>) => void>();
  const requests: ReturnType<typeof inspectFetch>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      // Like fetch: an aborted signal sends nothing.
      const signal = init?.signal ?? (input instanceof Request && input.signal);
      if (signal && signal.aborted) throw signal.reason;
      const request = inspectFetch(input, init);
      requests.push(request);
      if (request.path === "/auth/appearance")
        return Response.json({ enabledProviders: [] });
      if (request.path === "/auth/revoke-session") return revoke.promise;
      if (request.path === "/api/auth/get-session") {
        return Response.json({
          session: { id: "session", token: firstToken, userId: "user-first" },
          user: { id: "user-first" },
        });
      }
      return Response.json({});
    }),
  );
  const gate = await harness.run(
    "first",
    () => import("../../auth-code-exchange"),
  );
  const options = {
    persist: gate.persistKovaToken,
    attemptStart: gate.beginKovaAttempt,
  };
  harness.run("first", () =>
    render(
      <KovaAuthProvider
        authUrl={window.location.origin}
        publishableKey={publishableKey}
        initialSessionToken={firstToken}
        {...options}
      >
        <SdkSignOut started={started} />
      </KovaAuthProvider>,
    ),
  );
  const button = screen.getByRole("button", { name: "End session" });
  await waitFor(() => expect(button).toBeEnabled());
  harness.run("first", () => fireEvent.click(button));
  await waitFor(() =>
    expect(
      requests.some(
        ({ path, bearer }) =>
          path === "/auth/revoke-session" && bearer === firstToken,
      ),
    ).toBe(true),
  );
  expect(
    await harness.run("second", () =>
      second.signIn(secondToken, "user-second"),
    ),
  ).toBe(true);

  await harness.run("first", () =>
    act(async () => {
      revoke.resolve(Response.json({}));
      await started.mock.calls[0]?.[0];
    }),
  );
  // Only Yap's report, sent with the bearer before revocation: the SDK's
  // cookie step never went out.
  expect(
    requests.filter(({ path }) => path === "/api/auth/sign-out"),
  ).toMatchObject([{ bearer: firstToken }]);
  expect(
    requests.findIndex(({ path }) => path === "/api/auth/sign-out"),
  ).toBeLessThan(
    requests.findIndex(({ path }) => path === "/auth/revoke-session"),
  );
});

it("bounds an SDK cookie mint even when AbortSignal.timeout is unavailable", async () => {
  const harness = installTwoTabs();
  await loadAuthTab(harness, "first");
  const gate = await harness.run(
    "first",
    () => import("../../auth-code-exchange"),
  );
  const provider = {
    persist: gate.persistKovaToken,
    attemptStart: gate.beginKovaAttempt,
  };
  const signals: Array<AbortSignal | null> = [];
  const mint = deferred<Response>();
  vi.stubGlobal(
    "AbortSignal",
    new Proxy(AbortSignal, {
      get(target, key) {
        if (key === "timeout") return undefined;
        return target[key as keyof typeof AbortSignal];
      },
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const request = inspectFetch(input, init);
      if (request.path === "/auth/session-token") {
        signals.push(
          init?.signal ?? (input instanceof Request ? input.signal : null),
        );
        return mint.promise;
      }
      return Response.json(null);
    }),
  );
  vi.useFakeTimers();
  harness.run("first", () =>
    render(
      <KovaAuthProvider
        authUrl={window.location.origin}
        publishableKey={publishableKey}
        {...provider}
      >
        <div />
      </KovaAuthProvider>,
    ),
  );
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  } finally {
    await act(async () => mint.resolve(Response.json(null)));
  }
});
