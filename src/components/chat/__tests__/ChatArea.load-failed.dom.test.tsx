// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiGet,
  apiPost: vi.fn(() => new Promise(() => {})),
  apiPut: vi.fn(() => new Promise(() => {})),
}));

// The list, reduced to what this file asks of it.
type List = {
  endSpace?: boolean;
  onJump: (messageId: string) => void;
  onLoadAfter?: () => void;
};
vi.mock("../VirtualMessageList", () => ({
  default: ({ endSpace, onJump, onLoadAfter }: List) => (
    <>
      <p>End space: {endSpace ? "yes" : "no"}</p>
      <button type="button" onClick={() => onJump("m-old")}>
        Jump to a reply
      </button>
      <button type="button" onClick={() => onLoadAfter?.()}>
        Scroll to the end
      </button>
    </>
  ),
}));
vi.mock("../MessageInput", () => ({
  default: () => null,
  ComposerReadOnly: () => null,
}));
vi.mock("../ChatHeader", () => ({ ChatHeader: () => null }));

import { useChatStore } from "@/stores/chat-store";
import ChatArea from "../ChatArea";
import { modRoles, seedServer } from "./member-removal-fixture";

const initialState = useChatStore.getState();

afterEach(() => {
  cleanup();
  useChatStore.setState(initialState, true);
});

const message = (id: string, minute: number) => ({
  id,
  channel_id: "c-1",
  author_id: "u-lower",
  content: id,
  is_pinned: false,
  created_at: `2026-01-01T00:0${minute}:00.000Z`,
});

/** The row's live region, and the box that places "Jump to present". */
const row = () =>
  screen.getByText("Couldn't load messages.").closest('[role="status"]');
const jumpBox = () =>
  screen.getByRole("button", { name: "Jump to present" }).parentElement;

describe("chat: a failed load of newer messages", () => {
  it("lies on the bottom edge, with the list and the jump clear of it", async () => {
    let newerAnswers = false;
    apiGet.mockImplementation((url: string) => {
      if (url.includes("around=")) {
        return Promise.resolve({
          messages: [message("m-old", 1)],
          hasMoreBefore: true,
          hasMoreAfter: true,
        });
      }
      if (!url.includes("after=")) return new Promise(() => {});
      if (!newerAnswers) return Promise.reject(new Error("offline"));
      return Promise.resolve({
        messages: [message("m-new", 2)],
        hasMoreAfter: false,
      });
    });
    seedServer(modRoles);
    useChatStore.setState({ activeChannelId: "c-1" });
    render(
      <ChatArea
        channelId="c-1"
        channelName="general"
        serverId="s-1"
        showMembers={false}
        onMenuClick={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Jump to a reply" }));
    await waitFor(() => expect(jumpBox()).toHaveClass("bottom-2"));
    screen.getByText("End space: no");

    fireEvent.click(screen.getByRole("button", { name: "Scroll to the end" }));
    await screen.findByText("Couldn't load messages.");
    expect(row()).toHaveClass("bottom-0");
    expect(jumpBox()).toHaveClass("bottom-12");
    expect(jumpBox()).not.toHaveClass("bottom-2");
    screen.getByText("End space: yes");

    newerAnswers = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("End space: no");
    expect(screen.queryByText("Couldn't load messages.")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Jump to present" }),
    ).toBeNull();
  });
});
