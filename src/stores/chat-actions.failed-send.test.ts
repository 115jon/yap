// @vitest-environment jsdom
import {
  initialState,
  chatReducer,
  type ChatAction,
  type ChatState,
} from "@/lib/chat-reducer";
import type { Message } from "@/lib/types";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChatActions, useFailedSend } from "./chat-actions";
import { useDmBlockStore } from "./useDmBlockStore";

const mocks = vi.hoisted(() => ({ apiPost: vi.fn() }));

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
vi.mock("@/components/ui/toast", () => ({ toast: { error: vi.fn() } }));
vi.mock("./useSoundSettingsStore", () => ({
  useSoundSettingsStore: { getState: () => ({ hydrateFromBackend: vi.fn() }) },
}));

function setup() {
  let state: ChatState = {
    ...initialState,
    activeChannelId: "channel-1",
    user: { id: "user-1", username: "jon", display_name: "Jon" } as never,
  };
  const dispatch = (action: ChatAction) => {
    state = chatReducer(state, action);
  };
  const actions = createChatActions(() => state, dispatch);
  return { actions, dispatch, getState: () => state };
}

/** What the server stores for a send: the row the 201 and the echo carry. */
function serverMessage(body: { content: string; nonce: string }): Message {
  return {
    id: "server-1",
    channel_id: "channel-1",
    author_id: "user-1",
    content: body.content,
    reply_to_id: null,
    is_pinned: false,
    created_at: "2026-12-12T00:00:00.000Z",
    updated_at: null,
    nonce: body.nonce,
    attachments: [],
    reactions: [],
    reply_count: 0,
  } as unknown as Message;
}

describe("failed sends", () => {
  beforeEach(() => {
    mocks.apiPost.mockReset();
  });

  it("keeps the row as Not sent instead of deleting the text", async () => {
    mocks.apiPost.mockRejectedValueOnce(new Error("offline"));
    const { actions, getState } = setup();

    await actions.sendMessage("channel-1", "hello there");

    const row = getState().messages.at(-1);
    expect(row?.content).toBe("hello there");
    expect(row?.pending).toBe(true);
    const { result } = renderHook(() => useFailedSend(row?.nonce));
    expect(result.current?.content).toBe("hello there");
    expect(result.current?.retrying).toBe(false);
  });

  it("retries with the same nonce and clears the failure on success", async () => {
    mocks.apiPost.mockRejectedValueOnce(new Error("offline"));
    const { actions, getState } = setup();
    await actions.sendMessage("channel-1", "again");
    const nonce = getState().messages.at(-1)?.nonce;
    const { result, rerender } = renderHook(() => useFailedSend(nonce));

    mocks.apiPost.mockResolvedValueOnce({});
    await result.current!.retry();
    rerender();

    expect(mocks.apiPost).toHaveBeenLastCalledWith(
      "/api/channels/channel-1/messages",
      expect.objectContaining({ content: "again", nonce }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result.current).toBeUndefined();
  });

  it("discard removes the row and forgets the failure", async () => {
    mocks.apiPost.mockRejectedValueOnce(new Error("offline"));
    const { actions, getState } = setup();
    await actions.sendMessage("channel-1", "drop me");
    const nonce = getState().messages.at(-1)?.nonce;
    const { result, rerender } = renderHook(() => useFailedSend(nonce));

    result.current!.discard();
    rerender();

    expect(getState().messages.some((m) => m.nonce === nonce)).toBe(false);
    expect(result.current).toBeUndefined();
  });
});

describe("a send confirmed by its response", () => {
  beforeEach(() => {
    mocks.apiPost.mockReset();
  });

  it("replaces the optimistic row with the stored message, and the later echo adds nothing", async () => {
    mocks.apiPost.mockImplementationOnce(async (_url, body) =>
      serverMessage(body as { content: string; nonce: string }),
    );
    const { actions, dispatch, getState } = setup();

    await actions.sendMessage("channel-1", "hello");

    expect(getState().messages).toHaveLength(1);
    expect(getState().messages[0]).toMatchObject({
      id: "server-1",
      content: "hello",
      pending: false,
    });

    const echo = serverMessage({
      content: "hello",
      nonce: getState().messages[0].nonce as string,
    });
    dispatch({ type: "APPEND_MESSAGE", message: echo });

    expect(getState().messages).toHaveLength(1);
    expect(getState().messagesByChannelId["channel-1"]).toHaveLength(1);
  });

  it("keeps one row when the echo arrives before the response", async () => {
    const { actions, dispatch, getState } = setup();
    mocks.apiPost.mockImplementationOnce(async (_url, body) => {
      const stored = serverMessage(body as { content: string; nonce: string });
      dispatch({ type: "APPEND_MESSAGE", message: stored });
      return stored;
    });

    await actions.sendMessage("channel-1", "hello");

    expect(getState().messages).toHaveLength(1);
    expect(getState().messages[0]).toMatchObject({
      id: "server-1",
      pending: false,
    });
  });

  it("leaves the optimistic row as Not sent when the post fails", async () => {
    mocks.apiPost.mockRejectedValueOnce(new Error("offline"));
    const { actions, getState } = setup();

    await actions.sendMessage("channel-1", "hello");

    expect(getState().messages).toHaveLength(1);
    expect(getState().messages[0]).toMatchObject({
      content: "hello",
      pending: true,
    });
    expect(getState().messages[0].id).toMatch(/^pending-/);
  });
});

describe("sends refused over a block", () => {
  beforeEach(() => {
    mocks.apiPost.mockReset();
    useDmBlockStore.setState({ refusals: {}, notAccepting: {} });
  });

  function refusal(code: string, message: string) {
    return Object.assign(new Error(message), { status: 403, code });
  }

  it("drops the row (no Retry) and closes the DM's composer", async () => {
    mocks.apiPost.mockRejectedValueOnce(
      refusal("BLOCKED_BY_USER", "You can't message this user."),
    );
    const { actions, getState } = setup();

    await actions.sendMessage("channel-1", "hello?");

    expect(getState().messages.some((m) => m.content === "hello?")).toBe(false);
    expect(useDmBlockStore.getState().refusals["channel-1"]).toBe(
      "blocked_you",
    );
  });

  it("records the blocker's own block the same way", async () => {
    mocks.apiPost.mockRejectedValueOnce(
      refusal("USER_BLOCKED", "You blocked this user. Unblock to message."),
    );
    const { actions } = setup();

    await actions.sendMessage("channel-1", "hi");

    expect(useDmBlockStore.getState().refusals["channel-1"]).toBe(
      "you_blocked",
    );
  });
});

describe("sends refused by the recipient's DM setting", () => {
  beforeEach(() => {
    mocks.apiPost.mockReset();
    useDmBlockStore.setState({ refusals: {}, notAccepting: {} });
  });

  it("drops the row and keeps the server's sentence for the composer", async () => {
    mocks.apiPost.mockRejectedValueOnce(
      Object.assign(new Error("Alex isn't accepting messages from you."), {
        status: 403,
        code: "NOT_ACCEPTING_DMS",
      }),
    );
    const { actions, getState } = setup();

    await actions.sendMessage("channel-1", "hey");

    expect(getState().messages.some((m) => m.content === "hey")).toBe(false);
    expect(useDmBlockStore.getState().notAccepting["channel-1"]).toBe(
      "Alex isn't accepting messages from you.",
    );
    expect(useDmBlockStore.getState().refusals["channel-1"]).toBeUndefined();

    useDmBlockStore.getState().forget("channel-1");
    expect(
      useDmBlockStore.getState().notAccepting["channel-1"],
    ).toBeUndefined();
  });
});
