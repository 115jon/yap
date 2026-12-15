// @vitest-environment jsdom

import { renderHook, waitFor } from "@testing-library/react";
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

  const actions = {
    bootstrapChat: vi.fn().mockResolvedValue(undefined),
    getVerifiedBootstrapSession: vi.fn(() => undefined),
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
    mocks.actions.bootstrapChat.mockClear();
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
});
