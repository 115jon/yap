// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useChatStore } from "@/stores/chat-store";
import MemberList from "../MemberList";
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

/** Right-clicks `name`'s row in a list where Kick and Ban are wired up. */
function openMenuFor(
  members: ReturnType<typeof seedServer>,
  name: string,
  onKick = vi.fn(),
) {
  render(
    <MemberList
      members={members}
      onlineUsers={new Set()}
      currentUserId={me.id}
      serverId="s-1"
      onBan={vi.fn()}
      onKick={onKick}
    />,
  );
  fireEvent.contextMenu(
    screen.getByRole("button", { name: `${name} (Offline)` }),
  );
  expect(screen.getByRole("menuitem", { name: "Copy ID" })).toBeTruthy();
}

const offered = () =>
  ["Kick", "Ban"].filter((name) => screen.queryByRole("menuitem", { name }));

describe("member list menu: Kick and Ban", () => {
  it.each(cases)("against %s", (_, myRoles, ownerId, target, allowed) => {
    openMenuFor(seedServer(myRoles, { ownerId }), people[target].username);
    expect(offered()).toEqual(allowed ? ["Kick", "Ban"] : []);
  });

  it.each(rights)("with %s", (_, myRoles, expected) => {
    openMenuFor(seedServer(myRoles), people.lower.username);
    expect(offered()).toEqual(expected);
    // One divider above the actions, none left over without them.
    const outline = menuOutline();
    expect(outline.slice(outline.indexOf("Copy ID") + 1)).toEqual(
      expected.length ? ["-", ...expected] : [],
    );
  });

  it("offers neither on your own row, even as the owner", () => {
    openMenuFor(seedServer(modRoles, { ownerId: me.id }), me.username);
    expect(offered()).toEqual([]);
  });

  it("offers neither outside a server", () => {
    openMenuFor(
      seedServer(modRoles, { activeServerId: "@me" }),
      people.lower.username,
    );
    expect(offered()).toEqual([]);
  });

  it("hands Kick to the chat's dialog", () => {
    const onKick = vi.fn();
    openMenuFor(seedServer(modRoles), people.lower.username, onKick);
    fireEvent.click(screen.getByRole("menuitem", { name: "Kick" }));
    expect(onKick).toHaveBeenCalledWith(people.lower.id, "lower");
  });
});

describe("member list rows", () => {
  it("shows typing only for connected people and yourself", () => {
    const members = seedServer(modRoles);
    const { id, username } = people.lower;
    const list = (online: string[]) => (
      <MemberList
        members={members}
        onlineUsers={new Set(online)}
        typingUsers={new Set([id, me.id])}
        currentUserId={me.id}
        serverId="s-1"
      />
    );
    const { rerender } = render(list([]));
    expect(
      screen.getByRole("button", { name: `${username} (Offline)` }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: `${me.username} (Offline, typing)` }),
    ).toBeTruthy();
    rerender(list([id]));
    expect(
      screen.getByRole("button", { name: `${username} (Online, typing)` }),
    ).toBeTruthy();
  });
});
