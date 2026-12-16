// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetAppJwtForTests } from "@/lib/app-jwt";
import {
  recoverAppSession,
  resetAppSessionRecoveryForTests,
} from "@/lib/app-session-recovery";
import {
  clearSessionTokenRejected,
  LOGOUT_BROADCAST_KEY,
  markSessionTokenRejected,
  setDesktopAuthSession,
} from "@/lib/desktop-auth";
import { useChatStore } from "@/stores/chat-store";
import { useAppearanceTheme } from "../useAppearanceTheme";

const { setTheme } = vi.hoisted(() => ({ setTheme: vi.fn() }));

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark", setTheme }),
}));
vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_theme",
  getKovaAuthUrl: () => "",
}));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  apiUrl: (path: string) => path,
}));

const tokenKey = "kova-auth:pk_theme:session-token";
const oldUser = { id: "old-user", username: "old", theme_sync_enabled: true };

function bootstrapBody(userId: string) {
  return {
    me: { id: userId, username: userId, theme_sync_enabled: 1 },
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
    if (url === "/api/users/me")
      return Response.json(bootstrapBody(oldUser.id).me);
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

function bootstrap(userId = oldUser.id) {
  return useChatStore.getState().actions.bootstrapChat({
    expectedUserId: userId,
    includeNotifications: false,
    startup: { serverId: null, channelId: null },
  });
}

function signInFromOtherTab() {
  const receivingTab = window.sessionStorage;
  // Simulate a distinct tab's sessionStorage while sharing the same localStorage.
  const entries = new Map<string, string>();
  const signingInTab: Storage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value);
    },
    removeItem: (key) => {
      entries.delete(key);
    },
    clear: () => entries.clear(),
    key: (index) => [...entries.keys()][index] ?? null,
    get length() {
      return entries.size;
    },
  };
  const oldValue = localStorage.getItem(tokenKey);
  vi.stubGlobal("sessionStorage", signingInTab);
  localStorage.setItem(tokenKey, "new-token");
  vi.stubGlobal("sessionStorage", receivingTab);

  return () =>
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: tokenKey,
        oldValue,
        newValue: "new-token",
        storageArea: localStorage,
      }),
    );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  fetchMock.mockClear();
  oldPatchResponse = undefined;
  jwtResponse = undefined;
  resetAppJwtForTests();
  setTheme.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  localStorage.setItem(tokenKey, "old-token");
  useChatStore.getState().actions.resetReadStateTracking(null);
  useChatStore.setState({ user: oldUser });
  bootstrapResponse = Promise.resolve(Response.json(bootstrapBody(oldUser.id)));
});

afterEach(() => {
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
    expect(result.current.theme).toBe("dark");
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
      body: { themePreference: "dark", themeSyncEnabled: true },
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
    await act(async () => result.current.setAppearanceTheme("light"));
    expect(deliverStorageEvents).toBeDefined();
    expect(useChatStore.getState().user?.id).toBe(oldUser.id);
    expect(patchRequests()).toEqual([]);
    expect(actions.getVerifiedBootstrapSession(oldUser.id)).toBeUndefined();
    expect(oldProof?.aborted).toBe(true);

    bootstrapResponse = Promise.resolve(
      Response.json(bootstrapBody("new-user")),
    );
    await act(async () => bootstrap("new-user"));
    await act(async () => result.current.setAppearanceTheme("dark"));
    expect(patchRequests()).toEqual([
      {
        bearer: "Bearer new-token",
        body: { themePreference: "dark", themeSyncEnabled: true },
      },
    ]);
  } finally {
    stop();
    await act(async () => deliverStorageEvents?.());
  }
});

it("aborts the bootstrap proof synchronously on a same-tab token change", async () => {
  await bootstrap();
  const actions = useChatStore.getState().actions;
  const proof = actions.getVerifiedBootstrapSession(oldUser.id)?.signal;
  expect(proof?.aborted).toBe(false);

  setDesktopAuthSession("new-token");
  expect(proof?.aborted).toBe(true);
  expect(actions.getVerifiedBootstrapSession(oldUser.id)).toBeUndefined();
});

it("persists the theme after the rotated token re-verifies the same profile", async () => {
  await bootstrap();
  setDesktopAuthSession("new-token");
  const actions = useChatStore.getState().actions;
  const { result } = renderHook(() => useAppearanceTheme());
  await act(async () => result.current.setAppearanceTheme("light"));
  expect(patchRequests()).toEqual([]);
  await act(async () => actions.reverifyThemeSession(oldUser.id));
  await act(async () => result.current.setAppearanceTheme("light"));
  expect(patchRequests()).toEqual([
    {
      bearer: "Bearer new-token",
      body: { themePreference: "light", themeSyncEnabled: true },
    },
  ]);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/bootstrap",
    "/api/users/me",
    "/api/update-profile",
  ]);
});

it("does not retry a rejected theme PATCH under a replacement token", async () => {
  await bootstrap();
  const response = Promise.withResolvers<Response>();
  oldPatchResponse = response.promise;
  const { result } = renderHook(() => useAppearanceTheme());
  let pending: Promise<void> | undefined;
  act(() => {
    pending = result.current.setAppearanceTheme("light");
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
    pending = result.current.setAppearanceTheme("light");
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
  [
    "recovery 503",
    async () => {
      await recoverAppSession("old-token");
      clearSessionTokenRejected("old-token");
    },
  ],
  [
    "other-tab logout",
    () => {
      // The shared marker arrives before this tab's storage event.
      localStorage.setItem(LOGOUT_BROADCAST_KEY, String(Date.now()));
    },
  ],
  ["token rejection", () => markSessionTokenRejected("old-token")],
] as const)(
  "drops a pending theme PATCH after %s",
  async (_reason, invalidate) => {
    await bootstrap();
    localStorage.setItem("yap:kova-jwt", "1");
    const response = Promise.withResolvers<Response>();
    jwtResponse = response.promise;
    const { result } = renderHook(() => useAppearanceTheme());
    const pending = result.current.setAppearanceTheme("light");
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
