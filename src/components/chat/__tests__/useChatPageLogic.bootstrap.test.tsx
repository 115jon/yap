// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatPageLogic } from "../useChatPageLogic";

const mocks = vi.hoisted(() => {
  const state = {
    user: null,
    servers: [],
    activeServerId: null,
    activeChannelId: null,
    channels: [],
    dmChannels: [],
  };

  const verifiedListeners = new Set<() => void>();
  const actions = {
    bootstrapChat: vi.fn().mockResolvedValue(undefined),
    getVerifiedBootstrapSession: vi.fn<() => object | undefined>(
      () => undefined,
    ),
    peekVerifiedBootstrapSession: vi.fn<() => object | undefined>(
      () => undefined,
    ),
    verifiedListeners,
    subscribeVerifiedBootstrap: vi.fn((listener: () => void) => {
      verifiedListeners.add(listener);
      return () => verifiedListeners.delete(listener);
    }),
    reverifyThemeSession: vi.fn().mockResolvedValue(undefined),
    loadChannels: vi.fn(),
    loadMembers: vi.fn(),
    subscribeChannel: vi.fn(),
    unsubscribeChannel: vi.fn(),
    subscribeServer: vi.fn(),
    resetReadStateTracking: vi.fn(),
    setProfileUser: vi.fn(),
    dispatch: vi.fn(),
  };

  return { state, actions };
});

vi.mock("@/lib/desktop-auth", () => ({
  getDesktopAuthHandoffToken: vi.fn(() => "test-token"),
  getStoredKovaAuthSessionToken: vi.fn(() => "test-token"),
  subscribeDesktopTokenChanges: vi.fn(() => () => undefined),
}));

vi.mock("@/lib/media-pass", () => ({ startMediaPass: vi.fn(() => () => {}) }));

vi.mock("@/stores/chat-store", () => ({
  useChatStore: (selector: (state: typeof mocks.state) => unknown) =>
    selector(mocks.state),
  useChatActions: () => mocks.actions,
}));

vi.mock("@/stores/useCallStore", () => ({
  useCallStore: {
    getState: vi.fn(() => ({ status: "idle", endCall: vi.fn() })),
  },
}));

vi.mock("@kova/react", () => ({
  useUser: vi.fn(() => ({ user: { id: "user-1" } })),
}));

describe("useChatPageLogic bootstrap", () => {
  beforeEach(() => {
    mocks.actions.bootstrapChat.mockReset().mockResolvedValue(undefined);
    mocks.actions.getVerifiedBootstrapSession.mockClear();
    mocks.actions.peekVerifiedBootstrapSession
      .mockReset()
      .mockReturnValue(undefined);
    mocks.actions.reverifyThemeSession.mockClear();
    window.history.replaceState(null, "", "/chat");
  });

  it("starts bootstrap once under React StrictMode", async () => {
    function Wrapper({ children }: PropsWithChildren) {
      return <StrictMode>{children}</StrictMode>;
    }

    renderHook(() => useChatPageLogic(), { wrapper: Wrapper });

    await waitFor(() => {
      expect(mocks.actions.bootstrapChat).toHaveBeenCalledOnce();
    });
  });

  it("settles after a startup load that failed", async () => {
    mocks.actions.bootstrapChat.mockRejectedValueOnce(new Error("offline"));
    const { result } = renderHook(() => useChatPageLogic());
    expect(result.current.bootstrapSettled).toBe(false);
    await waitFor(() => expect(result.current.bootstrapSettled).toBe(true));
  });

  it("re-verifies the same profile only when the stored token rotates", async () => {
    const auth = await import("@/lib/desktop-auth");
    const listeners: Array<(token: string | null) => void> = [];
    vi.mocked(auth.getDesktopAuthHandoffToken).mockReturnValue("test-token");
    vi.mocked(auth.subscribeDesktopTokenChanges).mockImplementation(
      (listener) => {
        listeners.push(listener);
        return () => undefined;
      },
    );
    renderHook(() => useChatPageLogic());
    await waitFor(() =>
      expect(mocks.actions.bootstrapChat).toHaveBeenCalledOnce(),
    );
    expect(mocks.actions.reverifyThemeSession).not.toHaveBeenCalled();
    act(() => listeners.forEach((listener) => listener("test-token")));
    expect(mocks.actions.reverifyThemeSession).not.toHaveBeenCalled();

    vi.mocked(auth.getDesktopAuthHandoffToken).mockReturnValue("rotated-token");
    act(() => listeners.forEach((listener) => listener("rotated-token")));
    await waitFor(() =>
      expect(mocks.actions.reverifyThemeSession).toHaveBeenCalledWith("user-1"),
    );
    expect(mocks.actions.bootstrapChat).toHaveBeenCalledOnce();
    vi.mocked(auth.getDesktopAuthHandoffToken).mockReturnValue("test-token");
  });

  it("opens a URL with malformed percent-encoding with the generic bootstrap", async () => {
    window.history.replaceState(null, "", "/chat/%E0%A4%A/%zz");

    expect(() => renderHook(() => useChatPageLogic())).not.toThrow();

    await waitFor(() => {
      expect(mocks.actions.bootstrapChat).toHaveBeenCalledOnce();
    });
    expect(mocks.actions.bootstrapChat).toHaveBeenCalledWith(
      expect.objectContaining({
        startup: { serverId: null, channelId: null },
      }),
    );
  });

  it("does not bootstrap a fresh web session until a bearer token exists", async () => {
    const {
      getDesktopAuthHandoffToken,
      getStoredKovaAuthSessionToken,
      subscribeDesktopTokenChanges,
    } = await import("@/lib/desktop-auth");
    const tokenListeners: Array<(token: string | null) => void> = [];
    vi.mocked(getDesktopAuthHandoffToken).mockReturnValue(null);
    vi.mocked(getStoredKovaAuthSessionToken).mockReturnValue(null);
    vi.mocked(subscribeDesktopTokenChanges).mockImplementation((listener) => {
      tokenListeners.push(listener);
      return () => undefined;
    });

    renderHook(() => useChatPageLogic());

    await waitFor(() => {
      expect(subscribeDesktopTokenChanges).toHaveBeenCalled();
    });
    expect(mocks.actions.bootstrapChat).not.toHaveBeenCalled();

    vi.mocked(getDesktopAuthHandoffToken).mockReturnValue("fresh-token");
    vi.mocked(getStoredKovaAuthSessionToken).mockReturnValue("fresh-token");
    for (const listener of tokenListeners) {
      listener("fresh-token");
    }

    await waitFor(() => {
      expect(mocks.actions.bootstrapChat).toHaveBeenCalledOnce();
    });
  });

  it("readies the DM theme at profile seed while the inbox is pending", async () => {
    window.history.replaceState(null, "", "/chat/@me");
    const inbox = Promise.withResolvers<void>();
    mocks.actions.bootstrapChat.mockReturnValue(inbox.promise);
    const { result } = renderHook(() => useChatPageLogic());
    try {
      expect(result.current.shouldSyncTheme).toBe(false);
      mocks.actions.peekVerifiedBootstrapSession.mockReturnValue({});
      act(() => mocks.actions.verifiedListeners.forEach((fn) => fn()));
      expect(result.current.shouldSyncTheme).toBe(true);
      // The proof-clearing getter is for handlers; render only peeks.
      expect(mocks.actions.getVerifiedBootstrapSession).not.toHaveBeenCalled();
    } finally {
      await act(async () => inbox.resolve());
    }
  });
});
