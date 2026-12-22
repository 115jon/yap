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
vi.mock("@/lib/api-client", () => ({
  apiGet,
  apiPost: vi.fn(() => new Promise(() => {})),
  apiPut: vi.fn(() => new Promise(() => {})),
  apiPatch: vi.fn(() => new Promise(() => {})),
  apiDelete: vi.fn(() => new Promise(() => {})),
}));

import type { Message, User } from "@/lib/types";
import { useChatStore } from "@/stores/chat-store";
import MessageItem from "../MessageItem";
import ThreadSidebar from "../ThreadSidebar";
import {
  cases,
  me,
  menuOutline,
  modRoles,
  people,
  rights,
  seedServer,
} from "./member-removal-fixture";

const initialState = useChatStore.getState();

afterEach(() => {
  cleanup();
  useChatStore.setState(initialState, true);
});

function messageFrom(author: User): Message {
  return {
    id: `m-${author.id}`,
    channel_id: "c-1",
    author_id: author.id,
    author,
    content: `Hello from ${author.username}`,
    created_at: "2026-01-02T03:04:05.000Z",
    reactions: [],
    attachments: [],
    embeds: [],
  } as unknown as Message;
}

const noop = vi.fn();

function openMenuFor(author: User) {
  render(
    <MessageItem
      id="row"
      message={messageFrom(author)}
      showHeader
      currentUserId={me.id}
      canPin={false}
      onReply={noop}
      onPin={noop}
      onUnpin={noop}
      onJump={noop}
      onBan={noop}
      onKick={noop}
    />,
  );
  fireEvent.contextMenu(screen.getByText(`Hello from ${author.username}`));
  expect(screen.getByRole("menuitem", { name: "Copy text" })).toBeTruthy();
}

const banUser = () => screen.queryByRole("menuitem", { name: "Ban user" });

const kickUser = () => screen.queryByRole("menuitem", { name: "Kick user" });
const offered = () => [
  ...(kickUser() ? ["Kick"] : []),
  ...(banUser() ? ["Ban"] : []),
];

describe("message menu: Kick user and Ban user", () => {
  it.each(cases)("against %s", (_, myRoles, ownerId, target, allowed) => {
    seedServer(myRoles, { ownerId });
    openMenuFor(people[target]);
    expect(offered()).toEqual(allowed ? ["Kick", "Ban"] : []);
  });

  it.each(rights)("with %s", (_, myRoles, expected) => {
    seedServer(myRoles);
    openMenuFor(people.lower);
    expect(offered()).toEqual(expected);
    const outline = menuOutline();
    // One divider above the actions, none left over without them.
    expect(outline.slice(outline.indexOf("Copy ID") + 1)).toEqual(
      expected.length ? ["-", ...expected.map((name) => `${name} user`)] : [],
    );
  });

  it("offers only Ban for an author who is no longer a member", () => {
    seedServer(modRoles);
    openMenuFor({ id: "u-gone", username: "gone" } as User);
    expect(offered()).toEqual(["Ban"]);
  });

  it("offers neither on your own message, even as the owner", () => {
    seedServer(modRoles, { ownerId: me.id });
    openMenuFor(me);
    expect(offered()).toEqual([]);
  });

  it("offers neither outside a server", () => {
    seedServer(modRoles, { activeServerId: "@me" });
    openMenuFor(people.lower);
    expect(offered()).toEqual([]);
  });

  it("follows the same rule in the thread panel", async () => {
    // jsdom has no layout; the panel scrolls to its last reply.
    Element.prototype.scrollIntoView = vi.fn();
    apiGet.mockResolvedValue({
      root: messageFrom(people.higher),
      replies: [messageFrom(people.lower)],
    });
    seedServer(modRoles);
    render(
      <ThreadSidebar
        channelId="c-1"
        rootMessageId="m-u-higher"
        currentUserId={me.id}
        canPin={false}
        onReply={noop}
        onPin={noop}
        onUnpin={noop}
        onJump={noop}
        onBan={noop}
        onKick={noop}
        onClose={noop}
      />,
    );

    await waitFor(() => screen.getByText("Hello from higher"));
    fireEvent.contextMenu(screen.getByText("Hello from higher"));
    expect(screen.getByRole("menuitem", { name: "Copy text" })).toBeTruthy();
    expect(offered()).toEqual([]);

    cleanup();
    render(
      <ThreadSidebar
        channelId="c-1"
        rootMessageId="m-u-higher"
        currentUserId={me.id}
        canPin={false}
        onReply={noop}
        onPin={noop}
        onUnpin={noop}
        onJump={noop}
        onBan={noop}
        onKick={noop}
        onClose={noop}
      />,
    );
    await waitFor(() => screen.getByText("Hello from lower"));
    fireEvent.contextMenu(screen.getByText("Hello from lower"));
    expect(offered()).toEqual(["Kick", "Ban"]);
  });
});
