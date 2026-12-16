// @vitest-environment jsdom

/**
 * A call while the account behind the chat is checked: the real chat shell
 * (ChatLayout, ChatPageClient, CallVoiceManager) and the real auth record.
 * Only the voice session is faked, at useVoiceChannel: it counts the room
 * connections it opens, and on unmount it leaves the room and stops its
 * tracks, as the real hook's teardown does.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The first test loads the real chat shell.
vi.setConfig({ testTimeout: 30_000 });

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
const gateway = vi.hoisted(() => ({ mounts: 0, unmounts: 0, held: false }));
vi.mock("@/components/chat/ChatGateway", async () => {
  const React = await import("react");
  return {
    ChatGateway: ({ hold }: { hold?: boolean }) => {
      if (hold) gateway.held = true;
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

beforeEach(() => {
  voice.connections.length = 0;
  Object.assign(gateway, { mounts: 0, unmounts: 0, held: false });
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

function pageTransition(type: "pagehide" | "pageshow") {
  act(() => {
    window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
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

it("keeps a call's room connection through a check that ends as the same user", async () => {
  const { call } = await firstAccountInACall();

  pageTransition("pagehide");
  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });
  pageTransition("pageshow");
  expect(await screen.findByText("Checking your session…")).toBeInTheDocument();

  writeFromAnotherTab(
    { state: "signed-in", token: "tok_c", userId: "user-a" },
    true,
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });

  expect(screen.queryByText("Checking your session…")).toBeNull();
  // The same connection, never left: no reconnect, no gap.
  expect(voice.connections).toEqual([call]);
  expect(call.left).toBe(false);
  expect(call.tracks.every((track) => !track.stopped)).toBe(true);
  // The chat socket was held through the check, never dropped.
  expect(gateway).toEqual({ mounts: 1, unmounts: 0, held: true });
});

it("leaves the call and stops its tracks when the check finds another account", async () => {
  const { call } = await firstAccountInACall();

  writeFromAnotherTab({ state: "signed-in", token: "tok_c" });
  expect(await screen.findByText("Checking your session…")).toBeInTheDocument();
  expect(call.left).toBe(false);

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
