// @vitest-environment jsdom

/**
 * A call through the account's writes: the real chat shell
 * (ChatLayout, ChatPageClient, CallVoiceManager) and the real auth record.
 * Only the voice session is faked, at useVoiceChannel: it counts the room
 * connections it opens, and on unmount it leaves the room and stops its
 * tracks, as the real hook's teardown does.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const voice = vi.hoisted(() => ({
  connections: [] as { left: boolean; tracks: { stopped: boolean }[] }[],
}));

vi.mock("@/hooks/useVoiceChannel", async () => {
  const React = await import("react");
  return {
    useVoiceChannel: () => {
      const [room, setRoom] = React.useState<object | null>(null);
      // Connects once mounted, as the real session does (a render React
      // throws away opens nothing).
      React.useEffect(() => {
        const connection = { left: false, tracks: [{ stopped: false }] };
        voice.connections.push(connection);
        setRoom(connection);
        return () => {
          connection.left = true;
          for (const track of connection.tracks) track.stopped = true;
        };
      }, []);
      return { sfu: room, joined: !!room, connectionState: "connected" };
    },
  };
});
vi.mock("@/components/chat/VoiceMediaManager", () => ({
  VoiceMediaManager: () => null,
}));
// The incoming-call dialog is not under test (the earlier shell mounted the
// call beside it, behind one Suspense).
vi.mock("@/components/chat/IncomingCallModal", () => ({
  IncomingCallModal: () => null,
}));
vi.mock("@/lib/kova-auth-config", () => ({
  KOVA_AUTH_PUBLISHABLE_KEY: "pk_live_call_through_check",
  getKovaAuthUrl: () => "https://auth.test",
}));
vi.mock("@kova/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@kova/react")>()),
  useAuth: () => ({ userId: "user-a", isLoaded: true, isSignedIn: true }),
  useUser: () => ({ user: null, isLoaded: true, isSignedIn: true }),
  useKovaAuth: () => ({ isLoaded: true }),
}));
vi.mock("@tanstack/react-router", () => ({
  Navigate: () => null,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/components/CommandMenu", () => ({ default: () => null }));
const gateway = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));
vi.mock("@/components/chat/ChatGateway", async () => {
  const React = await import("react");
  return {
    ChatGateway: () => {
      React.useEffect(() => {
        gateway.mounts++;
        return () => {
          gateway.unmounts++;
        };
      }, []);
      return null;
    },
  };
});
vi.mock("@/components/chat/ConnectionReturn", () => ({
  ConnectionReturn: () => null,
}));
vi.mock("@/components/chat/ConnectionOverlay", () => ({
  ConnectionOverlay: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/chat/ImageViewerModal", () => ({
  ImageViewerModal: () => null,
}));
vi.mock("@/components/chat/SettingsHost", () => ({
  SettingsHost: () => null,
}));

// The real chat shell takes a while to load the first time; each test then
// loads it again from the warm cache.
beforeAll(async () => {
  await import("../ChatLayout");
}, 60_000);

beforeEach(() => {
  voice.connections.length = 0;
  Object.assign(gateway, { mounts: 0, unmounts: 0 });
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(unansweredGrants));
});

/**
 * The server has not answered who a new account generation is (its media
 * grant is still on the way); nothing else is served.
 */
function unansweredGrants(input: RequestInfo | URL): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/api/media/grant")) return new Promise(() => {});
  return Promise.resolve(Response.json(null, { status: 404 }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Another tab's write to the record. A new account generation unless `sameAccount`. */
function writeFromAnotherTab(
  next: { state: "signed-in" | "signed-out"; token?: string; userId?: string },
  sameAccount = false,
) {
  const current = JSON.parse(localStorage.getItem("yap:auth")!) as {
    rev: number;
    epoch?: number;
  };
  const rev = current.rev + 1;
  const newValue = JSON.stringify({
    ...next,
    rev,
    nonce: crypto.randomUUID(),
    epoch: sameAccount ? (current.epoch ?? current.rev) : rev,
  });
  act(() => {
    localStorage.setItem("yap:auth", newValue);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "yap:auth",
        newValue,
        storageArea: localStorage,
      }),
    );
  });
}

async function firstAccountInACall() {
  vi.resetModules();
  const state = await import("@/lib/auth-state");
  state.resetAuthStateForTests();
  const desktop = await import("@/lib/desktop-auth");
  expect(await desktop.acceptExplicitSignIn("tok_a", "user-a")).toBe(true);
  const { useCallStore } = await import("@/stores/useCallStore");
  useCallStore.setState({
    status: "active",
    hasJoinedSFU: true,
    voiceRoomId: "room-a",
    channelId: "dm-a",
  });
  const { ChatLayout } = await import("../ChatLayout");
  render(<ChatLayout userId="user-a" />);
  await waitFor(() => expect(voice.connections).toHaveLength(1));
  return { desktop, call: voice.connections[0]! };
}

it("keeps a call and its chat socket through a new bearer that names the same account", async () => {
  const { call } = await firstAccountInACall();
  const state = await import("@/lib/auth-state");

  await act(async () => {
    const renewed = await state.transition(state.readAuthState()!.rev, {
      state: "signed-in",
      token: "tok_a2",
      userId: "user-a",
      expiresAt: Date.now() + 60 * 60 * 1000,
    });
    expect(renewed.ok).toBe(true);
  });

  expect(screen.queryByText("Checking your session…")).toBeNull();
  // The same connection, never left: no reconnect, no gap.
  expect(voice.connections).toEqual([call]);
  expect(call.left).toBe(false);
  expect(call.tracks.every((track) => !track.stopped)).toBe(true);
  expect(gateway).toEqual({ mounts: 1, unmounts: 0 });
});

it("ends the call and the chat socket at once while a new account generation isn't named, and starts the chat again for the same account", async () => {
  const { call } = await firstAccountInACall();
  const { useChatStore } = await import("@/stores/chat-store");
  const disconnect = vi.spyOn(
    useChatStore.getState().gateway,
    "disconnectGateway",
  );

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });

  expect(await screen.findByText("Checking your session…")).toBeInTheDocument();
  expect(call.left).toBe(true);
  expect(call.tracks.every((track) => track.stopped)).toBe(true);
  expect(disconnect).toHaveBeenCalled();
  expect(gateway.unmounts).toBe(1);

  writeFromAnotherTab(
    { state: "signed-in", token: "tok_c", userId: "user-a" },
    true,
  );

  await waitFor(() =>
    expect(screen.queryByText("Checking your session…")).toBeNull(),
  );
  // A fresh chat, with its own socket.
  expect(gateway.mounts).toBe(2);
});

it("keeps the call ended when the check finds another account", async () => {
  const { call } = await firstAccountInACall();

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });
  expect(await screen.findByText("Checking your session…")).toBeInTheDocument();

  writeFromAnotherTab(
    { state: "signed-in", token: "tok_c", userId: "user-b" },
    true,
  );

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expect(call.left).toBe(true);
  expect(call.tracks.every((track) => track.stopped)).toBe(true);
  expect(voice.connections).toHaveLength(1);
});

it("leaves the call and stops its tracks at once when another account signs in", async () => {
  const { desktop, call } = await firstAccountInACall();
  const { useChatStore } = await import("@/stores/chat-store");
  const disconnect = vi.spyOn(
    useChatStore.getState().gateway,
    "disconnectGateway",
  );

  await act(async () => {
    expect(await desktop.acceptExplicitSignIn("tok_b", "user-b")).toBe(true);
  });

  expect(
    await screen.findByText("Signed in as someone else"),
  ).toBeInTheDocument();
  expect(call.left).toBe(true);
  expect(call.tracks.every((track) => track.stopped)).toBe(true);
  // Its chat socket goes now, not after an unmount's grace.
  expect(disconnect).toHaveBeenCalled();
});
