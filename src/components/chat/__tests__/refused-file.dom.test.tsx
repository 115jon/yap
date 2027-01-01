// @vitest-environment jsdom

/** A message the server refuses for one of its files: row, store and message box. */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  accountSignal,
  AUTH_STORAGE_KEY,
  resetAuthStateForTests,
} from "@/lib/auth-state";
import type { Attachment, Message } from "@/lib/types";
import { useChatStore } from "@/stores/chat-store";
import { clearDrafts, readDraft, updateDraft } from "@/stores/composer-drafts";
import MessageInput from "../MessageInput";
import MessageItem from "../MessageItem";

const { apiPost, toastError } = vi.hoisted(() => ({
  apiPost: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/lib/api-client", () => ({
  apiGet: vi.fn(() => new Promise(() => {})),
  apiPost,
  apiPut: vi.fn(() => new Promise(() => {})),
  apiDelete: vi.fn(() => Promise.resolve()),
  apiPatch: vi.fn(() => Promise.resolve()),
  apiUpload: vi.fn(),
}));
vi.mock("@/components/ui/toast", async (original) => {
  const real = await original<typeof import("@/components/ui/toast")>();
  return { ...real, toast: Object.assign(vi.fn(), { error: toastError }) };
});

const file = (id: string, filename: string, content_type = "application/zip") =>
  ({
    id,
    filename,
    content_type,
    size_bytes: 1000,
    file_key: `/f/${id}`,
    url: `/f/${id}`,
    is_nsfw: false,
  }) as Attachment;
const zip = file("f-zip", "holiday.zip");
const pdf = file("f-pdf", "plan.pdf", "application/pdf");
const photo = file("f-photo", "beach.png", "image/png");
const question = {
  id: "m-1",
  channel_id: "c-1",
  author_id: "ada",
  author: { id: "ada", username: "ada" },
  content: "Lunch?",
  is_pinned: false,
  created_at: "2026-01-01T00:00:00Z",
} as unknown as Message;

const refusal = (...ids: string[]) =>
  Object.assign(new Error("A file could not be attached."), {
    code: "ATTACHMENT_UNAVAILABLE",
    body: { code: "ATTACHMENT_UNAVAILABLE", attachment_ids: ids },
  });

const initial = useChatStore.getState();
function Chat() {
  const messages = useChatStore((s) => s.messages);
  const channelId = useChatStore((s) => s.activeChannelId)!;
  return (
    <TooltipProvider>
      {messages.map((message) => (
        <MessageItem
          key={message.id}
          id={`message-${message.id}`}
          message={message}
          currentUserId="me"
          showHeader
          canPin={false}
          onReply={vi.fn()}
          onPin={vi.fn()}
          onUnpin={vi.fn()}
          onJump={vi.fn()}
        />
      ))}
      <MessageInput
        channelId={channelId}
        channelName="general"
        onSend={vi.fn()}
        onTyping={() => {}}
      />
    </TooltipProvider>
  );
}

const show = (channelId: string, loaded?: Message[]) =>
  act(async () => {
    const { messagesByChannelId } = useChatStore.getState();
    const messages = loaded ?? messagesByChannelId[channelId] ?? [];
    useChatStore.setState({
      activeChannelId: channelId,
      messages,
      messagesByChannelId: { ...messagesByChannelId, [channelId]: messages },
    });
  });
/** Sends `text` with `files` in c-1 and has the server refuse it. */
const refuse = async (
  text: string,
  files: Attachment[],
  refused: Attachment[],
  reply?: Message,
) => {
  apiPost.mockRejectedValueOnce(refusal(...refused.map(({ id }) => id)));
  await act(() =>
    useChatStore.getState().actions.sendMessage(
      "c-1",
      text,
      reply?.id,
      reply,
      files.map(({ id }) => id),
      files,
      files.map(({ id }) => id),
    ),
  );
  apiPost.mockClear();
};
const row = () => document.querySelector<HTMLElement>("[data-failed]");
const press = (name: string) =>
  act(async () =>
    fireEvent.click(within(row()!).getByRole("button", { name })),
  );
const button = (name: string) => within(row()!).queryByRole("button", { name });
const lastBody = () => apiPost.mock.lastCall![1];

beforeEach(() => {
  apiPost.mockReset();
  toastError.mockReset();
  useChatStore.setState({
    user: { id: "me", username: "me" } as never,
    activeChannelId: "c-1",
    messages: [],
    messagesByChannelId: {},
  });
  render(<Chat />);
});
afterEach(() => {
  cleanup();
  act(clearDrafts);
  localStorage.clear();
  resetAuthStateForTests();
  useChatStore.setState(initial, true);
});

describe("a message refused for a file", () => {
  it("names the file and marks it, and can be sent without it", async () => {
    await refuse("The trip", [zip, pdf], [zip], question);
    expect(row()).toHaveTextContent(
      "“holiday.zip” is no longer available, so the message wasn't sent.",
    );
    expect(button("Retry")).toBeNull();
    expect(within(row()!).getAllByText("No longer available")).toHaveLength(1);
    expect(
      within(row()!).queryByRole("link", { name: /holiday\.zip/ }),
    ).toBeNull();
    expect(
      within(row()!).getByRole("link", { name: /plan\.pdf/ }),
    ).toBeInTheDocument();

    const { nonce } = useChatStore.getState().messages[0]!;
    const answer = Promise.withResolvers<Message>();
    apiPost.mockReturnValueOnce(answer.promise);
    await press("Send without it");
    expect(lastBody()).toEqual({
      content: "The trip",
      reply_to_id: "m-1",
      nonce,
      attachment_ids: ["f-pdf"],
      nsfw_attachment_ids: ["f-pdf"],
    });
    expect(row()).toHaveTextContent("Sending…");
    expect(row()).not.toHaveTextContent("holiday.zip");
    expect(row()).toHaveTextContent("plan.pdf");

    await act(async () =>
      answer.resolve({
        ...question,
        id: "m-9",
        author_id: "me",
        content: "The trip",
        nonce,
        attachments: [pdf],
      } as Message),
    );
    expect(row()).toBeNull();
    expect(screen.getByText("The trip")).toBeInTheDocument();
  });

  it("marks a picture too", async () => {
    await refuse("The trip", [photo, pdf], [photo]);
    expect(row()).toHaveTextContent("“beach.png” is no longer available");
    expect(within(row()!).getByText("No longer available")).toBeInTheDocument();
    expect(within(row()!).queryByRole("img", { name: /beach/ })).toBeNull();
  });

  it("counts several", async () => {
    await refuse("The trip", [zip, pdf, photo], [zip, photo]);
    expect(row()).toHaveTextContent(
      "2 files are no longer available, so the message wasn't sent.",
    );
    expect(within(row()!).getAllByText("No longer available")).toHaveLength(2);
    apiPost.mockReturnValueOnce(new Promise(() => {}));
    await press("Send without them");
    expect(lastBody().attachment_ids).toEqual(["f-pdf"]);
  });

  it("with nothing else in it can only be deleted", async () => {
    await refuse(" ", [zip], [zip]);
    expect(button("Send without it")).toBeNull();
    updateDraft("c-1", { value: "something else" });
    await press("Delete");
    expect(row()).toBeNull();
    expect(readDraft("c-1").value).toBe("something else");
  });

  it("refused again for another file names that one", async () => {
    await refuse("The trip", [zip, pdf], [zip]);
    apiPost.mockRejectedValueOnce(refusal("f-pdf"));
    await press("Send without it");
    expect(row()).toHaveTextContent("“plan.pdf” is no longer available");
    expect(row()).not.toHaveTextContent("holiday.zip");
    apiPost.mockReturnValueOnce(new Promise(() => {}));
    await press("Send without it");
    expect(lastBody()).toMatchObject({ content: "The trip" });
    expect(lastBody().attachment_ids ?? []).toEqual([]);
  });

  it("is an ordinary failed send again when the connection fails next", async () => {
    await refuse("The trip", [zip, pdf], [zip]);
    apiPost.mockRejectedValueOnce(new Error("offline"));
    await press("Send without it");
    expect(row()).toHaveTextContent("Not sent.");
    expect(row()).not.toHaveTextContent("holiday.zip");
    apiPost.mockReturnValueOnce(new Promise(() => {}));
    await press("Retry");
    expect(lastBody().attachment_ids).toEqual(["f-pdf"]);
  });

  it("keeps today's row for a refusal with another reason", async () => {
    const other = { ...refusal("f-zip"), code: "MISSING_PERMISSIONS" };
    apiPost.mockRejectedValueOnce(other);
    await act(() =>
      useChatStore
        .getState()
        .actions.sendMessage(
          "c-1",
          "The trip",
          undefined,
          undefined,
          ["f-zip"],
          [zip],
        ),
    );
    expect(row()).toHaveTextContent("Not sent.");
    expect(button("Retry")).not.toBeNull();
  });

  it("keeps today's row when the answer names none of its files", async () => {
    await refuse("The trip", [zip], [file("f-other", "other.zip")]);
    expect(row()).toHaveTextContent("Not sent.");
    expect(button("Retry")).not.toBeNull();
  });
});

describe("Delete on it", () => {
  it("gives text, reply and the good files back to the message box", async () => {
    await show("c-1", [question]);
    await refuse("The trip", [zip, { ...pdf, is_nsfw: true }], [zip], question);
    await press("Delete");
    expect(row()).toBeNull();
    const draft = readDraft("c-1");
    expect(draft.value).toBe("The trip");
    expect(draft.replyTo?.id).toBe("m-1");
    expect(draft.uploadedFiles).toMatchObject([
      {
        id: "f-pdf",
        filename: "plan.pdf",
        url: "/f/f-pdf",
        content_type: "application/pdf",
        size: 1000,
        is_nsfw: true,
      },
    ]);
  });

  it("without the reply when that message is gone", async () => {
    await show("c-1", [question]);
    await refuse("The trip", [zip, pdf], [zip], question);
    act(() =>
      useChatStore.getState().dispatch({ type: "DELETE_MESSAGE", id: "m-1" }),
    );
    await press("Delete");
    expect(readDraft("c-1")).toMatchObject({
      value: "The trip",
      replyTo: null,
      uploadedFiles: [{ id: "f-pdf" }],
    });
  });

  it("gives files back without a text", async () => {
    await refuse(" ", [zip, pdf], [zip]);
    await press("Delete");
    expect(row()).toBeNull();
    expect(readDraft("c-1")).toMatchObject({
      value: "",
      uploadedFiles: [{ id: "f-pdf" }],
    });
  });

  it.each([
    ["a text", { value: "half a line" }],
    ["a reply", { replyTo: question }],
    [
      "a file",
      {
        uploadedFiles: [
          {
            id: "f-new",
            url: "/f/new",
            filename: "new.zip",
            content_type: "application/zip",
            size: 1,
          },
        ],
      },
    ],
    [
      "an upload on its way",
      {
        pendingUploads: [
          {
            tempId: "up-1",
            file: new File(["x"], "new.zip"),
            progress: 0,
            abortController: new AbortController(),
          },
        ],
      },
    ],
    [
      "a file that is too big",
      {
        oversized: {
          files: [{ id: "big", name: "big.zip", size: 1 }],
          fits: 0,
        },
      },
    ],
  ])("keeps the row when the box has %s", async (_what, draft) => {
    await refuse("The trip", [zip, pdf], [zip]);
    act(() => updateDraft("c-1", draft));
    const before = readDraft("c-1");
    await press("Delete");
    expect(row()).toHaveTextContent("The trip");
    expect(readDraft("c-1")).toEqual(before);
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      "Empty the message box first",
      expect.anything(),
    );

    act(clearDrafts);
    await press("Delete");
    expect(row()).toBeNull();
    expect(readDraft("c-1").value).toBe("The trip");
  });

  it("gives it to the channel it was sent in, whichever is open", async () => {
    await refuse("The trip", [zip, pdf], [zip]);
    updateDraft("c-2", { value: "elsewhere" });
    const failed = row()!;
    const remove = within(failed).getByRole("button", { name: "Delete" });
    act(() => useChatStore.setState({ activeChannelId: "c-2" }));
    await act(async () => fireEvent.click(remove));
    expect(readDraft("c-1").value).toBe("The trip");
    expect(readDraft("c-2").value).toBe("elsewhere");
    await show("c-1");
    expect(row()).toBeNull();
  });

  it("gives nothing to another account", async () => {
    await refuse("private", [zip, pdf], [zip]);
    const remove = within(row()!).getByRole("button", { name: "Delete" });
    await act(async () => {
      localStorage.setItem(AUTH_STORAGE_KEY, "not a record");
      accountSignal();
    });
    await act(async () => fireEvent.click(remove));
    expect(readDraft("c-1")).toMatchObject({ value: "", uploadedFiles: [] });
  });
});
