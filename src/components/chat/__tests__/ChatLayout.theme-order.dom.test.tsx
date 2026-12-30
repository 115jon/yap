// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetAppJwtForTests } from "@/lib/app-jwt";
import {
  recoverAppSession,
  resetAppSessionRecoveryForTests,
} from "@/lib/app-session-recovery";
import {
  AUTH_STORAGE_KEY,
  readAuthState,
  resetAuthStateForTests,
} from "@/lib/auth-state";
import { acceptExplicitSignIn } from "@/lib/desktop-auth";
import { lookOf } from "@/lib/theme-preferences";
import { useChatStore } from "@/stores/chat-store";
import { resetThemeWriteQueueForTests } from "@/stores/theme-write-queue";
import { useAppearanceTheme } from "../useAppearanceTheme";

const { setTheme, themeState } = vi.hoisted(() => {
  const themeState = { value: "dark" };
  return {
    themeState,
    setTheme: vi.fn((next: string) => {
      themeState.value = next;
    }),
  };
});

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: themeState.value, setTheme }),
}));
vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_theme",
  getKovaAuthUrl: () => "",
}));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  apiUrl: (path: string) => path,
}));

const oldUser = { id: "old-user", username: "old", theme_sync_enabled: true };

let serverTheme: string | null = null;
let profileFailures = 0;

/** A write always carries the whole choice. */
function themeBody(mode: "light" | "dark") {
  return {
    themePreference: mode,
    themeSyncEnabled: true,
    themeFamily: "default",
    themeMode: mode,
  };
}

function bootstrapBody(userId: string) {
  return {
    me: {
      id: userId,
      username: userId,
      theme_sync_enabled: 1,
      theme_preference: serverTheme,
    },
    servers: [],
    readStates: { read_states: [], last_messages: [] },
    dms: [],
    friends: [],
    notifySettings: { settings: [] },
    channelsByServer: {},
  };
}

let bootstrapResponse: Promise<Response>;
let oldPatchResponse: Promise<Response> | undefined;
let jwtResponse: Promise<Response> | undefined;
const fetchMock = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/bootstrap") return bootstrapResponse;
    if (url === "/api/users/me") {
      if (profileFailures > 0) {
        profileFailures -= 1;
        // A refusal the request layer does not retry itself.
        return Response.json({ error: "Forbidden" }, { status: 403 });
      }
      return Response.json(bootstrapBody(oldUser.id).me);
    }
    if (url === "/api/pub/apps/pk_theme/session-token")
      return new Response(null, { status: 503 });
    if (url === "/api/pub/apps/pk_theme/token" && jwtResponse)
      return jwtResponse;
    if (url === "/api/update-profile") {
      if (
        new Headers(init?.headers).get("Authorization") ===
          "Bearer old-token" &&
        oldPatchResponse
      )
        return oldPatchResponse;
      return Response.json({ ok: true });
    }
    throw new Error("Unexpected request " + url);
  },
);

function patchRequests() {
  return fetchMock.mock.calls
    .filter(([input]) => String(input) === "/api/update-profile")
    .map(([, init]) => ({
      bearer: new Headers(init?.headers).get("Authorization"),
      body: JSON.parse(String(init?.body)),
    }));
}

function profileRequests() {
  return fetchMock.mock.calls.filter(
    ([input]) => String(input) === "/api/users/me",
  ).length;
}

function bootstrap(userId = oldUser.id) {
  return useChatStore.getState().actions.bootstrapChat({
    expectedUserId: userId,
    includeNotifications: false,
    startup: { serverId: null, channelId: null },
  });
}

/**
 * Another tab's write to the auth record, read here on this tab's next look
 * at the record; the returned call delivers its storage event.
 */
function writeFromAnotherTab(
  next:
    | { state: "signed-in"; token: string; userId: string }
    | { state: "signed-out"; cause: "signed-out" },
) {
  const current = readAuthState()!;
  const rev = current.rev + 1;
  const newValue = JSON.stringify({
    ...next,
    rev,
    nonce: crypto.randomUUID(),
    epoch: rev,
    at: Date.now(),
  });
  localStorage.setItem(AUTH_STORAGE_KEY, newValue);
  return () =>
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: AUTH_STORAGE_KEY,
        newValue,
        storageArea: localStorage,
      }),
    );
}

/** Another account signs in from another tab. */
function signInFromOtherTab() {
  return writeFromAnotherTab({
    state: "signed-in",
    token: "new-token",
    userId: "new-user",
  });
}

/** This account's bearer is renewed in this tab. */
async function renewBearer() {
  await act(async () => {
    expect(await acceptExplicitSignIn("new-token", oldUser.id)).toBe(true);
  });
}

beforeEach(async () => {
  localStorage.clear();
  resetAuthStateForTests();
  sessionStorage.clear();
  fetchMock.mockClear();
  oldPatchResponse = undefined;
  jwtResponse = undefined;
  resetAppJwtForTests();
  setTheme.mockClear();
  themeState.value = "dark";
  serverTheme = null;
  profileFailures = 0;
  vi.stubGlobal("fetch", fetchMock);
  expect(await acceptExplicitSignIn("old-token", oldUser.id)).toBe(true);
  useChatStore.getState().actions.resetReadStateTracking(null);
  useChatStore.setState({ user: oldUser });
  bootstrapResponse = Promise.resolve(Response.json(bootstrapBody(oldUser.id)));
});

afterEach(() => {
  vi.useRealTimers();
  resetThemeWriteQueueForTests();
  useChatStore.getState().actions.resetReadStateTracking(null);
  resetAppSessionRecoveryForTests();
  vi.unstubAllGlobals();
});

it("keeps the local theme until chat bootstrap verifies the current profile", async () => {
  const response = Promise.withResolvers<Response>();
  bootstrapResponse = response.promise;
  const bootstrapping = bootstrap();
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(([input]) => input === "/api/bootstrap"),
    ).toBe(true),
  );

  const { result } = renderHook(() =>
    useAppearanceTheme({ enableBootstrap: true }),
  );
  try {
    await act(async () => {});
    expect(result.current.look.mode).toBe("dark");
    expect(setTheme).not.toHaveBeenCalled();
    expect(patchRequests()).toEqual([]);
  } finally {
    await act(async () => {
      response.resolve(Response.json(bootstrapBody(oldUser.id)));
      await bootstrapping;
    });
  }
  expect(patchRequests()).toEqual([
    {
      bearer: "Bearer old-token",
      body: themeBody("dark"),
    },
  ]);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/bootstrap",
    "/api/update-profile",
  ]);
});

it("never sends the previous profile's theme PATCH after another tab changes accounts", async () => {
  await bootstrap();
  const actions = useChatStore.getState().actions;
  const oldProof = actions.getVerifiedBootstrapSession(oldUser.id)?.signal;
  expect(oldProof).toBeDefined();

  const { result } = renderHook(() => useAppearanceTheme());
  let deliverStorageEvents: (() => void) | undefined;
  const stop = useChatStore.subscribe((state) => {
    if (state.user?.theme_preference !== "light" || deliverStorageEvents)
      return;
    // Switch after the theme hook checks its identity, during the optimistic update.
    deliverStorageEvents = signInFromOtherTab();
  });
  try {
    await act(async () => result.current.setAppearanceTheme(lookOf("light")));
    expect(deliverStorageEvents).toBeDefined();
    expect(useChatStore.getState().user?.id).toBe(oldUser.id);
    expect(patchRequests()).toEqual([]);
    expect(actions.getVerifiedBootstrapSession(oldUser.id)).toBeUndefined();
    expect(oldProof?.aborted).toBe(true);

    bootstrapResponse = Promise.resolve(
      Response.json(bootstrapBody("new-user")),
    );
    await act(async () => bootstrap("new-user"));
    await act(async () => result.current.setAppearanceTheme(lookOf("dark")));
    expect(patchRequests()).toEqual([
      {
        bearer: "Bearer new-token",
        body: themeBody("dark"),
      },
    ]);
  } finally {
    stop();
    await act(async () => deliverStorageEvents?.());
  }
});

it("aborts the bootstrap proof as a same-tab token change lands", async () => {
  await bootstrap();
  const actions = useChatStore.getState().actions;
  const proof = actions.getVerifiedBootstrapSession(oldUser.id)?.signal;
  expect(proof?.aborted).toBe(false);

  await renewBearer();
  expect(proof?.aborted).toBe(true);
  expect(actions.getVerifiedBootstrapSession(oldUser.id)).toBeUndefined();
});

it("sends a theme picked during the reverify window once it verifies, without reverting it", async () => {
  serverTheme = "dark";
  await bootstrap();
  await renewBearer();
  const actions = useChatStore.getState().actions;
  const { result } = renderHook(() =>
    useAppearanceTheme({ enableBootstrap: true }),
  );
  await act(async () => result.current.setAppearanceTheme(lookOf("light")));
  expect(patchRequests()).toEqual([]);
  expect(themeState.value).toBe("light");

  await act(async () => actions.reverifyThemeSession(oldUser.id));
  await waitFor(() => expect(patchRequests()).toHaveLength(1));
  expect(patchRequests()).toEqual([
    {
      bearer: "Bearer new-token",
      body: themeBody("light"),
    },
  ]);
  expect(setTheme.mock.calls).toEqual([["light"]]);
  expect(result.current.preferences.themePreference).toBe("light");
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/bootstrap",
    "/api/users/me",
    "/api/update-profile",
  ]);
});

it("sends only the latest theme picked while waiting", async () => {
  await bootstrap();
  await renewBearer();
  const { result } = renderHook(() => useAppearanceTheme());
  await act(async () => result.current.setAppearanceTheme(lookOf("light")));
  await act(async () => result.current.setAppearanceTheme(lookOf("dark")));
  await act(async () =>
    useChatStore.getState().actions.reverifyThemeSession(oldUser.id),
  );
  await waitFor(() => expect(patchRequests()).toHaveLength(1));
  expect(patchRequests()[0]?.body).toEqual(themeBody("dark"));
});

it("retries a failed reverify with backoff, then sends the theme", async () => {
  await bootstrap();
  await renewBearer();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  profileFailures = 1;
  const { result } = renderHook(() => useAppearanceTheme());
  await act(async () => result.current.setAppearanceTheme(lookOf("light")));

  await act(async () => vi.advanceTimersByTimeAsync(1_500));
  expect(profileRequests()).toBe(1);
  expect(patchRequests()).toEqual([]);

  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  expect(profileRequests()).toBe(2);
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(patchRequests()).toHaveLength(1);
  expect(patchRequests()[0]).toEqual({
    bearer: "Bearer new-token",
    body: themeBody("light"),
  });
});

it("retries the reverify when the window regains focus", async () => {
  await bootstrap();
  await renewBearer();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  profileFailures = 1;
  const { result } = renderHook(() => useAppearanceTheme());
  await act(async () => result.current.setAppearanceTheme(lookOf("light")));
  await act(async () => vi.advanceTimersByTimeAsync(1_500));
  expect(patchRequests()).toEqual([]);

  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(patchRequests()).toHaveLength(1);
});

it("drops a waiting theme when the account changes", async () => {
  await bootstrap();
  await renewBearer();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { result } = renderHook(() => useAppearanceTheme());
  await act(async () => result.current.setAppearanceTheme(lookOf("light")));

  act(() => useChatStore.setState({ user: { ...oldUser, id: "other-user" } }));
  await act(async () => vi.advanceTimersByTimeAsync(60_000));

  expect(patchRequests()).toEqual([]);
  expect(profileRequests()).toBe(0);
});

it("does not retry a rejected theme PATCH under a replacement token", async () => {
  await bootstrap();
  const response = Promise.withResolvers<Response>();
  oldPatchResponse = response.promise;
  const { result } = renderHook(() => useAppearanceTheme());
  let pending: Promise<void> | undefined;
  act(() => {
    pending = result.current.setAppearanceTheme(lookOf("light"));
  });
  await waitFor(() => expect(patchRequests()).toHaveLength(1));

  const deliver = signInFromOtherTab();
  try {
    await act(async () => {
      response.resolve(
        Response.json({ error: "Unauthorized" }, { status: 401 }),
      );
      await pending;
    });
    expect(patchRequests().map((request) => request.bearer)).toEqual([
      "Bearer old-token",
    ]);
  } finally {
    await act(async () => deliver());
  }
});

it("drops the theme PATCH if the stored token changes during the bearer exchange", async () => {
  await bootstrap();
  localStorage.setItem("yap:kova-jwt", "1");
  const response = Promise.withResolvers<Response>();
  jwtResponse = response.promise;
  const { result } = renderHook(() => useAppearanceTheme());
  let pending: Promise<void> | undefined;
  act(() => {
    pending = result.current.setAppearanceTheme(lookOf("light"));
  });
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(
        ([input]) => input === "/api/pub/apps/pk_theme/token",
      ),
    ).toBe(true),
  );

  const deliver = signInFromOtherTab();
  try {
    await act(async () => {
      response.resolve(Response.json({ token: "old-jwt", expires_in: 300 }));
      await pending;
    });
    expect(patchRequests()).toEqual([]);
  } finally {
    await act(async () => deliver());
  }
});

it.each([
  ["recovery 503", () => recoverAppSession("old-token")],
  [
    "other-tab sign-out",
    () => {
      // Read on this tab's next look at the record, before its storage event.
      writeFromAnotherTab({ state: "signed-out", cause: "signed-out" });
    },
  ],
  [
    "a renewed bearer",
    async () => {
      expect(await acceptExplicitSignIn("new-token", oldUser.id)).toBe(true);
    },
  ],
] as const)(
  "drops a pending theme PATCH after %s",
  async (_reason, invalidate) => {
    await bootstrap();
    localStorage.setItem("yap:kova-jwt", "1");
    const response = Promise.withResolvers<Response>();
    jwtResponse = response.promise;
    const { result } = renderHook(() => useAppearanceTheme());
    const pending = result.current.setAppearanceTheme(lookOf("light"));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url]) => url === "/api/pub/apps/pk_theme/token",
        ),
      ).toBe(true),
    );
    await act(async () => {
      await invalidate();
      response.resolve(Response.json({ token: "old-jwt", expires_in: 300 }));
      await pending;
    });
    expect(patchRequests()).toEqual([]);
  },
);
