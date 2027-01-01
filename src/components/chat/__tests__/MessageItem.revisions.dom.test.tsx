// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useChatStore } from "@/stores/chat-store";
import MessageItem from "../MessageItem";

const { apiPatch } = vi.hoisted(() => ({ apiPatch: vi.fn() }));
vi.mock("@/lib/api-client", () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  apiPatch,
}));

const initial = useChatStore.getState();
afterEach(() => {
  cleanup();
  useChatStore.setState(initial, true);
});

function Row() {
  const message = useChatStore((s) => s.messages[0]!);
  return (
    <MessageItem
      id="row"
      message={message}
      currentUserId="me"
      showHeader
      canPin={false}
      onReply={vi.fn()}
      onPin={vi.fn()}
      onUnpin={vi.fn()}
      onJump={vi.fn()}
    />
  );
}

it("puts the latest confirmed edit back after removing a preview and failing to save", async () => {
  useChatStore.setState({ activeChannelId: "c" });
  const { dispatch } = useChatStore.getState();
  dispatch({
    type: "APPEND_MESSAGE",
    message: {
      id: "m",
      channel_id: "c",
      author_id: "me",
      author: { id: "me", username: "me" },
      content: "Original",
      content_revision: 1,
      is_pinned: false,
      created_at: "2026-01-01T00:00:00Z",
    },
  });
  dispatch({
    type: "UPDATE_MESSAGE",
    id: "m",
    content_revision: 3,
    embeds: [
      {
        id: "p",
        type: "link",
        url: "https://example.org/",
        rawTitle: "A preview",
        fields: [],
      },
    ],
  });
  render(<Row />);

  apiPatch.mockResolvedValueOnce({});
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: "Remove embeds" },
      { timeout: 5000 },
    ),
    {
      shiftKey: true,
    },
  );
  expect(screen.queryByRole("button", { name: "Remove embeds" })).toBeNull();
  expect(apiPatch).toHaveBeenCalledWith("/api/channels/c/messages", {
    message_id: "m",
    embeds: [],
  });

  let refuse!: () => void;
  apiPatch.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        refuse = () => reject(new Error("Refused"));
      }),
  );
  fireEvent.contextMenu(screen.getByText("Original"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit message" }));
  const editor = screen.getByRole("textbox", { name: "Edit message" });
  fireEvent.change(editor, { target: { value: "My edit" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(screen.getByText("My edit")).toBeTruthy();
  act(() =>
    dispatch({
      type: "UPDATE_MESSAGE",
      id: "m",
      content_revision: 2,
      content: "Confirmed elsewhere",
    }),
  );
  expect(screen.getByText("My edit")).toBeTruthy();
  await act(async () => refuse());
  // The edit is open again with what was typed; closed, the row has the latest.
  const reopened = screen.getByRole("textbox", { name: "Edit message" });
  expect(reopened).toHaveValue("My edit");
  fireEvent.keyDown(reopened, { key: "Escape" });
  expect(screen.getByText("Confirmed elsewhere")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Remove embeds" })).toBeNull();
});
