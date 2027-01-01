// @vitest-environment jsdom
import { resetAuthStateForTests } from "@/lib/auth-state";
import {
  initialState,
  chatReducer,
  type ChatAction,
  type ChatState,
} from "@/lib/chat-reducer";
import { DEFAULT_FETCH_TIMEOUT_MS } from "@/lib/safe-fetch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatActions } from "./chat-actions";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  toastDismiss: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  apiDelete: vi.fn(),
  apiGet: mocks.apiGet,
  apiPatch: vi.fn(),
  apiPost: mocks.apiPost,
  apiPut: vi.fn(),
}));
vi.mock("./useMediaSafetySettingsStore", () => ({
  useMediaSafetySettingsStore: {
    getState: () => ({ hydrateSettings: vi.fn(), setCurrentUser: vi.fn() }),
  },
}));
vi.mock("@/components/ui/toast", () => ({
  toast: { dismiss: mocks.toastDismiss, error: mocks.toastError },
}));
vi.mock("./useSoundSettingsStore", () => ({
  useSoundSettingsStore: { getState: () => ({ hydrateFromBackend: vi.fn() }) },
}));

type Request = {
  body: { status: string; custom_status?: string | null };
  signal?: AbortSignal;
  answer: () => void;
  fail: (error: unknown) => void;
};
let requests: Request[];

function setup() {
  let state: ChatState = {
    ...initialState,
    user: { id: "user-1", username: "jon", display_name: "Jon" } as never,
  };
  const actions = createChatActions(
    () => state,
    (action: ChatAction) => {
      state = chatReducer(state, action);
    },
  );
  return {
    actions,
    status: () => state.user?.status,
    shown: () => [state.user?.status, state.user?.custom_status ?? null],
    change: (action: ChatAction) => {
      state = chatReducer(state, action);
    },
  };
}

/** Lets every settled answer run its follow-up. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const sent = () => requests.map(({ body }) => body);
const refused = (status: number) =>
  Object.assign(new Error("log text"), { status });

describe("saving the own status", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    requests = [];
    mocks.toastDismiss.mockReset();
    mocks.toastError.mockReset();
    mocks.apiGet.mockReset().mockRejectedValue(new Error("no read"));
    mocks.apiPost.mockReset().mockImplementation(
      (
        _url: string,
        body: Request["body"],
        options?: { signal?: AbortSignal },
      ) =>
        new Promise<void>((resolve, reject) => {
          requests.push({
            body,
            signal: options?.signal,
            answer: () => resolve(),
            fail: reject,
          });
        }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetAuthStateForTests();
    localStorage.clear();
  });

  it("sends one choice at a time, and only the last one after it", async () => {
    const { actions, status } = setup();
    actions.updateStatus("online", null);
    actions.updateStatus("idle", null);
    actions.updateStatus("offline", null);
    await settle();
    expect(status()).toBe("offline");
    expect(sent()).toEqual([{ status: "online", custom_status: null }]);

    requests[0].answer();
    await settle();
    expect(sent().slice(1)).toEqual([
      { status: "offline", custom_status: null },
    ]);

    requests[1].answer();
    await settle();
    expect(requests).toHaveLength(2);

    actions.updateStatus("dnd", null);
    await settle();
    expect(sent().slice(2)).toEqual([{ status: "dnd", custom_status: null }]);
  });

  it("keeps the custom status when a choice names none", async () => {
    const { actions } = setup();
    actions.updateStatus("online", "Shipping");
    requests[0].answer();
    await settle();
    actions.updateStatus("dnd");
    expect(sent()[1]).toEqual({ status: "dnd", custom_status: "Shipping" });
  });

  it("sends a custom status that was still waiting with a later choice", async () => {
    const { actions } = setup();
    actions.updateStatus("online");
    actions.updateStatus("online", "Shipping");
    actions.updateStatus("dnd");
    requests[0].answer();
    await settle();
    expect(sent().slice(1)).toEqual([
      { status: "dnd", custom_status: "Shipping" },
    ]);
  });

  it("does not bring back a cleared custom status after a failed save", async () => {
    const { actions } = setup();
    actions.updateStatus("online", "Shipping");
    actions.updateStatus("online", "Later");
    actions.updateStatus("online", null);
    requests[0].fail(refused(503));
    await settle();
    expect(sent().slice(1)).toEqual([
      { status: "online", custom_status: null },
    ]);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("says so when the last choice was not applied, and can try again", async () => {
    const { actions } = setup();
    actions.updateStatus("offline", null);
    requests[0].fail(refused(503));
    await settle();
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
      "Unable to update your status. Try again in a moment.",
      { id: "status", account: true },
    );

    actions.updateStatus("offline", null);
    expect(requests).toHaveLength(2);
    expect(mocks.toastDismiss).not.toHaveBeenCalled();
    requests[1].answer();
    await settle();
    expect(mocks.toastDismiss).toHaveBeenCalledExactlyOnceWith("status");
  });

  it("goes on with the last choice when a save never answers", async () => {
    const { actions } = setup();
    actions.updateStatus("online", null);
    actions.updateStatus("offline", null);
    await vi.advanceTimersByTimeAsync(DEFAULT_FETCH_TIMEOUT_MS - 1);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests[0].signal?.aborted).toBe(true);
    expect(sent()[1]).toEqual({ status: "offline", custom_status: null });
  });

  it("goes back to the saved status when the save fails", async () => {
    const { actions, shown } = setup();
    actions.updateStatus("online", "Shipping");
    requests[0].answer();
    await settle();
    expect(actions.statusUnsettled()).toBe(false);

    actions.updateStatus("dnd", "Later");
    expect(actions.statusUnsettled()).toBe(true);
    requests[1].fail(refused(500));
    await settle();
    expect(shown()).toEqual(["online", "Shipping"]);
    expect(localStorage.getItem("user-status")).toBe("online");
    expect(actions.statusUnsettled()).toBe(true);

    actions.updateStatus("dnd", "Later");
    requests[2].answer();
    await settle();
    expect(shown()).toEqual(["dnd", "Later"]);
    expect(actions.statusUnsettled()).toBe(false);
  });

  it("goes back to the first of two choices when only the second fails", async () => {
    const { actions, shown } = setup();
    actions.updateStatus("idle", "First");
    actions.updateStatus("dnd", "Second");
    requests[0].answer();
    await settle();
    requests[1].fail(refused(500));
    await settle();
    expect(shown()).toEqual(["idle", "First"]);
    expect(localStorage.getItem("user-status")).toBe("idle");
  });

  it("goes back to where it began when both choices fail", async () => {
    const { actions, shown } = setup();
    actions.updateStatus("idle", "First");
    actions.updateStatus("dnd", "Second");
    requests[0].fail(refused(500));
    await settle();
    expect(shown()).toEqual(["dnd", "Second"]);
    requests[1].fail(refused(500));
    await settle();
    expect(shown()).toEqual(["online", null]);
  });

  it("keeps the second choice when the first fails late", async () => {
    const { actions, shown } = setup();
    actions.updateStatus("idle", "First");
    actions.updateStatus("dnd", "Second");
    requests[0].fail(refused(500));
    await settle();
    requests[1].answer();
    await settle();
    expect(shown()).toEqual(["dnd", "Second"]);
    expect(actions.statusUnsettled()).toBe(false);
  });

  it.each([
    ["the custom status", "dnd", "Elsewhere"],
    ["the status", "idle", "Here"],
  ] as const)(
    "leaves %s another device set during a save that fails",
    async (_what, status, customStatus) => {
      const { actions, change, shown } = setup();
      actions.updateStatus("dnd", "Here");
      change({
        type: "UPDATE_USER_STATUS",
        userId: "user-1",
        status,
        customStatus,
      });
      requests[0].fail(refused(500));
      await settle();
      expect(shown()).toEqual([status, customStatus]);
      expect(actions.statusUnsettled()).toBe(true);
    },
  );

  it("keeps a status that is saved but not shown to others", async () => {
    const { actions, shown } = setup();
    const notApplied = Object.assign(refused(503), {
      code: "STATUS_NOT_APPLIED",
    });
    actions.updateStatus("dnd", "Shipping");
    requests[0].fail(notApplied);
    await settle();
    expect(shown()).toEqual(["dnd", "Shipping"]);
    expect(mocks.toastError).toHaveBeenCalledOnce();
    expect(actions.statusUnsettled()).toBe(true);

    // It is also what a later failure goes back to.
    actions.updateStatus("idle", "Later");
    actions.updateStatus("online", "Last");
    requests[1].fail(notApplied);
    await settle();
    requests[2].fail(refused(500));
    await settle();
    expect(shown()).toEqual(["idle", "Later"]);
  });

  it("goes back when a save never answers", async () => {
    const { actions, shown } = setup();
    actions.updateStatus("dnd", "Shipping");
    await vi.advanceTimersByTimeAsync(DEFAULT_FETCH_TIMEOUT_MS);
    expect(shown()).toEqual(["online", null]);
    expect(actions.statusUnsettled()).toBe(true);
  });

  it("goes back to a status another device set before the waiting choice", async () => {
    const { actions, change, shown } = setup();
    actions.updateStatus("idle", "A");
    change({
      type: "UPDATE_USER_STATUS",
      userId: "user-1",
      status: "dnd",
      customStatus: "B",
    });
    actions.updateStatus("online", "C");
    actions.updateStatus("online", "D");
    requests[0].fail(refused(500));
    await settle();
    requests[1].fail(refused(500));
    await settle();
    expect(shown()).toEqual(["dnd", "B"]);
  });

  describe("reading the status back after a save without an answer", () => {
    type Read = { status: string; custom_status: string | null };
    /** Saves a status that gets no answer; `read` answers the read after it. */
    async function unanswered() {
      let read = (_status: Read) => {};
      let failRead = (_error: unknown) => {};
      mocks.apiGet.mockImplementation(
        () =>
          new Promise<Read>((resolve, reject) => {
            read = resolve;
            failRead = reject;
          }),
      );
      const store = setup();
      store.actions.updateStatus("dnd", "Shipping");
      requests[0].fail(new TypeError("Failed to fetch"));
      await settle();
      expect(store.shown()).toEqual(["online", null]);
      expect(mocks.toastError).toHaveBeenCalledOnce();
      expect(mocks.apiGet).toHaveBeenCalledExactlyOnceWith("/api/presence", {
        signal: expect.any(AbortSignal),
      });
      return { ...store, read, failRead };
    }

    it("shows the status that did arrive, and takes the error away", async () => {
      const { actions, read, shown } = await unanswered();
      read({ status: "dnd", custom_status: "Shipping" });
      await settle();
      expect(shown()).toEqual(["dnd", "Shipping"]);
      expect(localStorage.getItem("user-status")).toBe("dnd");
      expect(mocks.toastDismiss).toHaveBeenCalledExactlyOnceWith("status");
      expect(actions.statusUnsettled()).toBe(true);
    });

    it("keeps the error when the server has another status", async () => {
      const { read, shown } = await unanswered();
      read({ status: "idle", custom_status: "Older" });
      await settle();
      expect(shown()).toEqual(["idle", "Older"]);
      expect(localStorage.getItem("user-status")).toBe("idle");
      expect(mocks.toastDismiss).not.toHaveBeenCalled();
    });

    it("stays on the old status when the read fails", async () => {
      const { actions, failRead, shown } = await unanswered();
      failRead(new TypeError("Failed to fetch"));
      await settle();
      expect(shown()).toEqual(["online", null]);
      expect(mocks.toastDismiss).not.toHaveBeenCalled();
      expect(mocks.apiGet).toHaveBeenCalledOnce();
      expect(actions.statusUnsettled()).toBe(true);
    });

    it("gives the read the deadline of a save", async () => {
      await unanswered();
      const { signal } = mocks.apiGet.mock.calls[0][1];
      await vi.advanceTimersByTimeAsync(DEFAULT_FETCH_TIMEOUT_MS - 1);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
    });

    it("drops the read for a choice made meanwhile", async () => {
      const { actions, read, shown } = await unanswered();
      // The same as on screen, so only the save itself tells them apart.
      actions.updateStatus("online", null);
      expect(requests).toHaveLength(2);
      read({ status: "dnd", custom_status: "Shipping" });
      await settle();
      expect(shown()).toEqual(["online", null]);
      requests[1].answer();
      await settle();
      expect(shown()).toEqual(["online", null]);
    });

    it("drops the read for a choice saved meanwhile", async () => {
      const { actions, read, shown } = await unanswered();
      actions.updateStatus("online", null);
      requests[1].answer();
      await settle();
      read({ status: "dnd", custom_status: "Shipping" });
      await settle();
      expect(shown()).toEqual(["online", null]);
    });

    it("drops the read for a status another device set meanwhile", async () => {
      const { change, read, shown } = await unanswered();
      change({
        type: "UPDATE_USER_STATUS",
        userId: "user-1",
        status: "online",
        customStatus: "Elsewhere",
      });
      read({ status: "dnd", custom_status: "Shipping" });
      await settle();
      expect(shown()).toEqual(["online", "Elsewhere"]);
      expect(mocks.toastDismiss).not.toHaveBeenCalled();
    });

    it("drops the read after an account change", async () => {
      const { read, shown } = await unanswered();
      resetAuthStateForTests();
      read({ status: "dnd", custom_status: "Shipping" });
      await settle();
      expect(shown()).toEqual(["online", null]);
      expect(localStorage.getItem("user-status")).toBe("online");
    });

    it("does not read after an answer", async () => {
      const { actions } = setup();
      actions.updateStatus("dnd", null);
      requests[0].fail(refused(500));
      await settle();
      expect(mocks.apiGet).not.toHaveBeenCalled();
    });
  });

  it("does not go back after the account changed", async () => {
    const { actions, change, shown } = setup();
    actions.updateStatus("dnd", "Shipping");
    resetAuthStateForTests();
    change({
      type: "SET_USER",
      user: {
        id: "user-2",
        username: "sam",
        status: "dnd",
        custom_status: "Shipping",
      } as never,
    });
    requests[0].fail(refused(500));
    await settle();
    expect(shown()).toEqual(["dnd", "Shipping"]);
    expect(localStorage.getItem("user-status")).toBe("dnd");
    expect(actions.statusUnsettled()).toBe(false);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("forgets a failed save when the account changes", async () => {
    const { actions } = setup();
    actions.updateStatus("dnd", null);
    requests[0].fail(refused(500));
    await settle();
    expect(actions.statusUnsettled()).toBe(true);
    resetAuthStateForTests();
    expect(actions.statusUnsettled()).toBe(false);
  });

  it("drops a waiting choice when the account changes", async () => {
    const { actions } = setup();
    actions.updateStatus("online", null);
    actions.updateStatus("offline", null);
    resetAuthStateForTests();
    actions.updateStatus("dnd", null);
    requests[0].fail(new Error("dropped"));
    await settle();
    expect(sent()).toEqual([
      { status: "online", custom_status: null },
      { status: "dnd", custom_status: null },
    ]);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});
