// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createBrowserHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { carryAddressOnOwnStep, useBackButton } from "@/hooks/useBackButton";
import { initialState } from "@/lib/chat-reducer";
import { makeBody } from "@/stores/bootstrap-fixture";
import { createChatActions } from "@/stores/chat-actions";
import { useChatStore } from "@/stores/chat-store";
import { useChatPageLogic } from "../useChatPageLogic";

// The router's own browser history, the back stack and the store run for real.

// Before the router's, as in src/router.tsx.
carryAddressOnOwnStep();

type BrowserHistory = ReturnType<typeof createBrowserHistory>;
const router = vi.hoisted(() => ({ history: null as unknown }));
const browser = () => router.history as BrowserHistory;

vi.mock("@kova/react", () => {
  const user = { id: "user-1" };
  return { useUser: () => ({ user }) };
});
vi.mock("@tanstack/react-router", async (original) => {
  const navigate = async ({ to }: { to: string }) => browser().replace(to);
  return {
    ...(await original<typeof import("@tanstack/react-router")>()),
    useNavigate: () => navigate,
  };
});
vi.mock("@/lib/desktop-auth", () => ({
  getDesktopAuthHandoffToken: vi.fn(() => "test-token"),
  getStoredKovaAuthSessionToken: vi.fn(() => "test-token"),
  subscribeDesktopTokenChanges: vi.fn(() => () => undefined),
  waitForDesktopToken: vi.fn(async () => "test-token"),
}));
vi.mock("@/lib/app-session-recovery", () => ({
  captureActiveSessionProof: (token: string) => ({
    token,
    account: new AbortController().signal,
  }),
  isActiveSessionProof: () => true,
  recoverAppSession: async () => null,
  noteVerifiedAppSession: async () => {},
  getAppSessionState: () => "active",
  subscribeAppSessionState: () => () => undefined,
}));
vi.mock("@/lib/platform", async (original) => ({
  ...(await original<typeof import("@/lib/platform")>()),
  apiUrl: (path: string) => `https://meet.test${path}`,
}));
vi.mock("@/lib/kova-auth-config", () => ({ KOVA_AUTH_PUBLISHABLE_KEY: null }));
vi.mock("@/lib/media-pass", () => ({ startMediaPass: () => () => undefined }));

const body = makeBody();
const DM1 = body.dms[0].id;
const DM2 = "dm-two";
type Place = [serverId: string, channelId: string];
const A: Place = ["server-1", "ch-server-1-0"];
const B: Place = ["server-1", "ch-server-1-1"];
const C: Place = ["server-2", "ch-server-2-0"];
const D: Place = ["@me", DM1];
const E: Place = ["@me", DM2];

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 4));
  });
const show = async ([serverId, channelId]: Place) => {
  act(() =>
    useChatStore
      .getState()
      .dispatch({ type: "SWITCH_SERVER", serverId, channelId }),
  );
  await settle();
};
const go = async (delta: number) => {
  act(() => window.history.go(delta));
  await settle();
};
const address = () => decodeURIComponent(window.location.pathname);
const pathOf = (place: Place) => `/chat/${place.join("/")}`;
const onScreen = () => {
  const { activeServerId, activeChannelId } = useChatStore.getState();
  return [activeServerId, activeChannelId];
};
/** Address, screen and the router all name `place`. */
const expectAt = (place: Place) => {
  expect(onScreen()).toEqual(place);
  expect(address()).toBe(pathOf(place));
  expect(decodeURIComponent(browser().location.pathname)).toBe(pathOf(place));
};

/** What the chat's own back handler does; true opens the sidebar (phone). */
let base: () => boolean;
/** The router's key for the entry the page was opened with. */
let firstKey: string;

/** Opens the page at `path`, with the entry the chat's back handler adds. */
async function openAt(path: string) {
  window.history.pushState(null, "", path);
  router.history = createBrowserHistory();
  firstKey = window.history.state.__TSR_key;
  const page = renderHook(
    ({ dialog }: { dialog: null | (() => void) }) => {
      useBackButton(() => base());
      useBackButton(() => {
        dialog?.();
        return true;
      }, dialog !== null);
      return useChatPageLogic();
    },
    { initialProps: { dialog: null as null | (() => void) } },
  );
  await waitFor(() => expect(useChatStore.getState().user?.id).toBe("user-1"));
  await settle();
  return page;
}

beforeEach(() => {
  localStorage.clear();
  base = () => false;
  const load = {
    ...makeBody(),
    dms: [body.dms[0], { ...body.dms[0], id: DM2 }],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      new URL(String(input), "https://meet.test").pathname === "/api/bootstrap"
        ? Response.json(load)
        : Response.json({ error: "unavailable" }, { status: 503 }),
    ),
  );
  const { getState, setState } = useChatStore;
  setState({
    ...initialState,
    actions: createChatActions(getState, getState().dispatch),
  });
});

afterEach(async () => {
  await settle();
  cleanup();
  await settle();
  browser().destroy();
  vi.unstubAllGlobals();
});

describe("the address after Back", () => {
  it.each<[string, Place, Place]>([
    ["a server channel to a direct message", A, D],
    ["a direct message to another", E, D],
    ["a channel to another", A, B],
    ["a server to another", A, C],
    ["a direct message to a server channel", D, B],
  ])("names the open chat (%s)", async (_, from, to) => {
    await openAt(pathOf(A));
    await show(from);
    await show(to);
    const entries = window.history.length;
    await go(-1);
    expectAt(to);
    expect(window.history.length).toBe(entries);
  });

  it("names the open chat after two switches, Forward and another switch", async () => {
    await openAt(pathOf(A));
    await show(B);
    await show(D);
    await go(-1);
    expectAt(D);
    await go(1);
    expectAt(D);
    await go(-1);
    await show(C);
    expectAt(C);
    await go(1);
    expectAt(C);
  });

  it.each(["in the same tab", "after a reload"])(
    "names the open chat when the page goes, and opens it again %s",
    async (how) => {
      const page = await openAt(pathOf(A));
      await show(D);
      // A session check or the signed-out screen takes the chat's place.
      page.unmount();
      await settle();
      await settle();
      expect(address()).toBe(pathOf(D));
      if (how === "after a reload") {
        const { getState, setState } = useChatStore;
        setState({
          ...initialState,
          actions: createChatActions(getState, getState().dispatch),
        });
      }
      renderHook(() => {
        useBackButton(() => base());
        return useChatPageLogic();
      });
      await waitFor(() =>
        expect(useChatStore.getState().user?.id).toBe("user-1"),
      );
      await settle();
      await settle();
      expectAt(D);
    },
  );

  it("is written once when the page also answers our own step back", async () => {
    window.history.pushState(null, "", pathOf(A));
    router.history = createBrowserHistory();
    firstKey = window.history.state.__TSR_key;
    // No base handler, so closing the panel takes the entry away.
    const { rerender } = renderHook(
      ({ panel }) => {
        useBackButton(() => true, panel);
        return useChatPageLogic();
      },
      { initialProps: { panel: true } },
    );
    await waitFor(() =>
      expect(useChatStore.getState().user?.id).toBe("user-1"),
    );
    await settle();
    await show(D);
    const entries = window.history.length;
    const replace = vi.spyOn(History.prototype, "replaceState");
    rerender({ panel: false });
    await settle();
    await settle();
    expectAt(D);
    expect(window.history.state.__TSR_key).toBe(firstKey);
    expect(window.history.length).toBe(entries);
    // The open chat's address with the landed entry's own state, nothing else.
    expect(
      replace.mock.calls.map(([state, , url]) => [
        (state as { __TSR_key?: string }).__TSR_key,
        decodeURIComponent(String(url)),
      ]),
    ).toEqual([[firstKey, pathOf(D)]]);
    replace.mockRestore();
  });

  it("leaves the chat with a second Back", async () => {
    window.history.pushState(null, "", "/privacy");
    await openAt(pathOf(A));
    await show(B);
    await go(-1);
    await go(-1);
    expect(window.location.pathname).toBe("/privacy");
  });

  it("names the open chat when Back opens the sidebar", async () => {
    const opened = vi.fn(() => true);
    base = opened;
    await openAt(pathOf(A));
    await show(D);
    await go(-1);
    expect(opened).toHaveBeenCalledTimes(1);
    expectAt(D);
    // The entry the sidebar added is there for the next Back.
    await go(-1);
    expect(opened).toHaveBeenCalledTimes(2);
    expectAt(D);
  });

  it("names the open chat when Back closes a dialog", async () => {
    const page = await openAt(pathOf(A));
    await show(D);
    const close = vi.fn(() => page.rerender({ dialog: null }));
    page.rerender({ dialog: close });
    await settle();
    await go(-1);
    expect(close).toHaveBeenCalledTimes(1);
    expectAt(D);
  });

  it("keeps a link to a message of the open chat", async () => {
    await openAt(pathOf(A));
    await show(B);
    window.history.replaceState(null, "", `${pathOf(B)}?message=m1`);
    window.history.pushState(null, "", pathOf(B));
    await go(-1);
    expect(window.location.search).toBe("?message=m1");
  });

  it("names no message any more once its jump is done", async () => {
    const page = await openAt(`${pathOf(B)}?message=m1`);
    await go(-1);
    expect(window.location.search).toBe("?message=m1");
    act(() =>
      page.result.current.uiDispatch({ type: "SET_PENDING_JUMP", jump: null }),
    );
    await settle();
    await go(-1);
    expectAt(B);
    expect(window.location.search).toBe("");
  });

  it("keeps the router's state of the entry", async () => {
    await openAt(pathOf(A));
    await show(D);
    await go(-1);
    expect(firstKey).toEqual(expect.any(String));
    expect(window.history.state.__TSR_key).toBe(firstKey);
  });
});
