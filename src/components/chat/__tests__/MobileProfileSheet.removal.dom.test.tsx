// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api-client", () => ({
  apiGet: vi.fn(() => new Promise(() => {})),
  apiPost: vi.fn(() => new Promise(() => {})),
  apiPut: vi.fn(() => new Promise(() => {})),
  apiPatch: vi.fn(() => new Promise(() => {})),
  apiDelete: vi.fn(() => new Promise(() => {})),
}));

import type { User } from "@/lib/types";
import { useChatStore } from "@/stores/chat-store";
import MobileProfileSheet from "../MobileProfileSheet";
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

function renderSheet(user: User) {
  render(
    <MobileProfileSheet
      open
      user={user}
      onClose={vi.fn()}
      onOpenProfileEditor={vi.fn()}
      onKick={vi.fn()}
      onBan={vi.fn()}
    />,
  );
}

const offeredKeys = () =>
  ["Kick", "Ban"].filter((name) => screen.queryByRole("button", { name }));

describe("phone profile sheet: Kick and Ban", () => {
  it.each(cases)("against %s", (_, myRoles, ownerId, target, offered) => {
    seedServer(myRoles, { ownerId });
    renderSheet(people[target]);
    expect(offeredKeys()).toEqual(offered ? ["Kick", "Ban"] : []);
    // No empty section is left behind.
    expect(screen.queryByText("Moderator actions") !== null).toBe(offered);
  });

  it("are absent on your own profile, even as the owner", () => {
    seedServer(modRoles, { ownerId: me.id });
    renderSheet(me);
    expect(offeredKeys()).toEqual([]);
  });

  it("are absent outside a server", () => {
    seedServer(modRoles, { activeServerId: "@me" });
    renderSheet(people.lower);
    expect(offeredKeys()).toEqual([]);
  });
});
