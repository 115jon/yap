// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState } from "@/lib/chat-reducer";
import { makeBody } from "@/stores/bootstrap-fixture";
import { createChatActions } from "@/stores/chat-actions";
import { useChatStore } from "@/stores/chat-store";
import { useChatPageLogic } from "../useChatPageLogic";

// The real store, reducer and startup load run: only the network, the signed-in
// user and the router are stand-ins.

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));

vi.mock("@kova/react", () => ({ useUser: () => ({ user: auth.user }) }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => async () => undefined,
}));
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

const json = (body: unknown, status = 200) => Response.json(body, { status });
const unavailable = () => json({ error: "unavailable" }, 503);

const DM = makeBody().dms[0].id;
const dmsOf = (...ids: string[]) =>
  ids.map((id) => ({ ...makeBody().dms[0], id }));

/** What each path answers; a function may hold its answer back. */
let answers: Record<string, () => Response | Promise<Response>>;
let asked: string[];

const active = () => {
  const { activeServerId, activeChannelId } = useChatStore.getState();
  return [activeServerId, activeChannelId];
};
const openConversation = (channelId: string) =>
  act(async () =>
    useChatStore
      .getState()
      .dispatch({ type: "SWITCH_SERVER", serverId: "@me", channelId }),
  );
const askedFor = (path: string, times = 1) =>
  waitFor(() =>
    expect(asked.filter((p) => p === path).length).toBeGreaterThanOrEqual(
      times,
    ),
  );
const listStored = (id: string) =>
  waitFor(() =>
    expect(useChatStore.getState().dmChannels.map((d) => d.id)).toContain(id),
  );
/** Lets every pending promise and zero timer of the load run. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 2));
  });

function openPage(path: string, userId: string | null) {
  window.history.replaceState(null, "", path);
  auth.user = userId ? { id: userId } : null;
  const page = renderHook(() => useChatPageLogic());
  return {
    ...page,
    signInAs(id: string) {
      auth.user = { id };
      page.rerender();
    },
  };
}

/** The one-request load is down; the lists are fetched one by one. */
const fallBackToSeparateLoads = (dms: () => Response | Promise<Response>) => {
  const body = makeBody();
  Object.assign(answers, {
    "/api/bootstrap": unavailable,
    "/api/users/me": () => json(body.me),
    "/api/servers": () => json(body.servers),
    "/api/dms": dms,
  });
};

beforeEach(() => {
  localStorage.clear();
  asked = [];
  answers = {
    "/api/bootstrap": () => json(makeBody()),
    "/api/notifications": () => json({ notifications: [], unread_count: 0 }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), "https://meet.test");
      if (init?.method === "POST") {
        return (answers[`POST ${pathname}`] ?? unavailable)();
      }
      asked.push(pathname);
      return (answers[pathname] ?? unavailable)();
    }),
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
  vi.unstubAllGlobals();
});

describe("a link to a conversation while the page loads", () => {
  it("survives a first load that is thrown away when the user arrives", async () => {
    const first = Promise.withResolvers<Response>();
    const second = Promise.withResolvers<Response>();
    const loads = [first, second];
    answers["/api/bootstrap"] = () => loads.shift()!.promise;
    const page = openPage(`/chat/@me/${DM}`, null);
    await askedFor("/api/bootstrap");
    page.signInAs("user-1");

    await act(async () => first.resolve(json(makeBody())));
    await askedFor("/api/bootstrap", 2);
    await settle();
    expect(active()).toEqual(["@me", DM]);
    // The load that counts is still running.
    expect(page.result.current.bootstrapSettled).toBe(false);

    await act(async () => second.resolve(json(makeBody())));
    await listStored(DM);
    await settle();
    expect(active()).toEqual(["@me", DM]);
    expect(page.result.current.bootstrapSettled).toBe(true);
  });

  it("survives a first load that ends before the user arrives", async () => {
    const page = openPage(`/chat/@me/${DM}`, null);
    await waitFor(() =>
      expect(page.result.current.bootstrapSettled).toBe(true),
    );
    await settle();
    expect(active()).toEqual(["@me", DM]);

    page.signInAs("user-1");
    await listStored(DM);
    await settle();
    expect(active()).toEqual(["@me", DM]);
  });

  it("survives a list that could not be read", async () => {
    fallBackToSeparateLoads(unavailable);
    const page = openPage(`/chat/@me/${DM}`, "user-1");
    await waitFor(() =>
      expect(page.result.current.bootstrapSettled).toBe(true),
    );
    await askedFor("/api/dms");
    await settle();
    expect(useChatStore.getState().user?.id).toBe("user-1");
    expect(active()).toEqual(["@me", DM]);
  });

  it("closes a conversation that is not in the list", async () => {
    openPage("/chat/@me/gone", "user-1");
    await listStored(DM);
    await waitFor(() => expect(active()).toEqual(["@me", null]));
    // Nor is it the one Direct messages comes back to.
    expect(localStorage.getItem("lastActiveChannels:user-1")).toBe("{}");
  });

  it("closes a dead link when the list is really empty", async () => {
    answers["/api/bootstrap"] = () => json({ ...makeBody(), dms: [] });
    openPage("/chat/@me/gone", "user-1");
    await waitFor(() => expect(active()).toEqual(["@me", null]));
  });
});

describe("a conversation opened before the list has arrived", () => {
  it("stays open until the list says otherwise", async () => {
    const list = Promise.withResolvers<Response>();
    fallBackToSeparateLoads(() => list.promise);
    const page = openPage("/chat/server-1", "user-1");
    await askedFor("/api/dms");
    await waitFor(() =>
      expect(page.result.current.bootstrapSettled).toBe(true),
    );

    await openConversation(DM);
    await settle();
    expect(active()).toEqual(["@me", DM]);

    await act(async () => list.resolve(json(dmsOf(DM))));
    await listStored(DM);
    await settle();
    expect(active()).toEqual(["@me", DM]);

    await openConversation("gone");
    await waitFor(() => expect(active()).toEqual(["@me", null]));
  });

  it("is the last one when Direct messages is opened that early", async () => {
    localStorage.setItem(
      "lastActiveChannels:user-1",
      JSON.stringify({ "@me": DM }),
    );
    const list = Promise.withResolvers<Response>();
    fallBackToSeparateLoads(() => list.promise);
    const page = openPage("/chat/server-1", "user-1");
    await askedFor("/api/dms");
    await waitFor(() => expect(active()[0]).toBe("server-1"));

    act(() => page.result.current.handleSelectServer("@me"));
    expect(active()).toEqual(["@me", DM]);
    await act(async () => list.resolve(json(dmsOf(DM))));
    await listStored(DM);
    await settle();
    expect(active()).toEqual(["@me", DM]);
  });
});

describe("a conversation started while the list is being read", () => {
  it("stays open when the answer is from before it", async () => {
    answers["POST /api/dms"] = () => json(dmsOf("dm-new")[0]);
    openPage(`/chat/@me/${DM}`, "user-1");
    await listStored(DM);
    const list = Promise.withResolvers<Response>();
    answers["/api/dms"] = () => list.promise;
    const { actions } = useChatStore.getState();
    const reading = actions.loadDmChannels();
    await askedFor("/api/dms");
    await act(async () => {
      expect(await actions.openDm("someone new")).toBe("dm-new");
    });
    await openConversation("dm-new");

    list.resolve(json(dmsOf(DM)));
    await act(() => reading);
    await settle();
    expect(active()).toEqual(["@me", "dm-new"]);

    // A list asked for later does not have it: then it is gone.
    answers["/api/dms"] = () => json(dmsOf(DM));
    await act(() => actions.loadDmChannels());
    await waitFor(() => expect(active()).toEqual(["@me", null]));
  });
});

describe("another account signing in", () => {
  it("does not take a list that names another user for its own", async () => {
    const body = makeBody();
    answers["/api/bootstrap"] = () =>
      json({ ...body, me: { ...body.me, id: "user-2" } });
    useChatStore.setState({ user: { id: "user-1", username: "one" } });
    openPage("/chat/@me/dm-of-first", "user-1");
    await listStored(DM);
    await settle();
    expect(active()).toEqual(["@me", "dm-of-first"]);
  });

  it("does not judge its conversation by the previous account's list", async () => {
    const page = openPage(`/chat/@me/${DM}`, "user-1");
    await listStored(DM);
    await settle();

    const next = Promise.withResolvers<Response>();
    answers["/api/bootstrap"] = () => next.promise;
    page.signInAs("user-2");
    await askedFor("/api/bootstrap", 2);
    await openConversation("dm-of-second");
    await settle();
    expect(active()).toEqual(["@me", "dm-of-second"]);

    const body = makeBody();
    await act(async () =>
      next.resolve(
        json({
          ...body,
          me: { ...body.me, id: "user-2" },
          dms: dmsOf("dm-of-second"),
        }),
      ),
    );
    await listStored("dm-of-second");
    await settle();
    expect(active()).toEqual(["@me", "dm-of-second"]);

    // The previous account's conversation is not this one's.
    await openConversation(DM);
    await waitFor(() => expect(active()).toEqual(["@me", null]));
  });

  it("asks again when the first account comes back", async () => {
    const page = openPage(`/chat/@me/${DM}`, "user-1");
    await listStored(DM);
    await settle();

    answers["/api/bootstrap"] = () => new Promise<Response>(() => {});
    page.signInAs("user-2");
    await askedFor("/api/bootstrap", 2);
    page.signInAs("user-1");
    await openConversation("new-since");
    await settle();
    expect(active()).toEqual(["@me", "new-since"]);
  });
});
