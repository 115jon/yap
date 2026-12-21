// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useChatStore } from "@/stores/chat-store";
import MemberList from "../MemberList";
import {
  cases,
  me,
  modRoles,
  people,
  seedServer,
} from "./member-removal-fixture";

const initialState = useChatStore.getState();

afterEach(() => {
  cleanup();
  useChatStore.setState(initialState, true);
});

/** Right-clicks `name`'s row in a list where Ban is wired up. */
function openMenuFor(members: ReturnType<typeof seedServer>, name: string) {
  render(
    <MemberList
      members={members}
      onlineUsers={new Set()}
      currentUserId={me.id}
      serverId="s-1"
      onBan={vi.fn()}
    />,
  );
  fireEvent.contextMenu(
    screen.getByRole("button", { name: `${name} (Offline)` }),
  );
  expect(screen.getByRole("menuitem", { name: "Copy ID" })).toBeTruthy();
}

describe("member list menu: Ban", () => {
  it.each(cases)("against %s", (_, myRoles, ownerId, target, offered) => {
    openMenuFor(seedServer(myRoles, { ownerId }), people[target].username);
    expect(screen.queryByRole("menuitem", { name: "Ban" }) !== null).toBe(
      offered,
    );
  });

  it("is absent on your own row, even as the owner", () => {
    openMenuFor(seedServer(modRoles, { ownerId: me.id }), me.username);
    expect(screen.queryByRole("menuitem", { name: "Ban" })).toBeNull();
  });

  it("is absent outside a server", () => {
    openMenuFor(
      seedServer(modRoles, { activeServerId: "@me" }),
      people.lower.username,
    );
    expect(screen.queryByRole("menuitem", { name: "Ban" })).toBeNull();
  });
});
