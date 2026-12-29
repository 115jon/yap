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
  apiPost: vi.fn(),
  toastDismiss: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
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
  return { actions, status: () => state.user?.status };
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
