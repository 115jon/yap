// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api-client", () => ({
  apiGet: vi.fn(() => new Promise(() => {})),
  apiPost: vi.fn(() => new Promise(() => {})),
  apiPut: vi.fn(() => new Promise(() => {})),
  apiPatch: vi.fn(() => new Promise(() => {})),
  apiDelete: vi.fn(() => new Promise(() => {})),
}));

import { useChatStore } from "@/stores/chat-store";
import { useChatArea } from "../useChatArea";
import { adminRoles, me, modRoles, seedServer } from "./member-removal-fixture";

const initialState = useChatStore.getState();

afterEach(() => {
  cleanup();
  useChatStore.setState(initialState, true);
});

const canBan = () =>
  renderHook(() => useChatArea({ channelId: null })).result.current.canBan;

describe("useChatArea: wiring Ban into the chat", () => {
  it.each([
    ["a moderator", modRoles, undefined, true],
    ["an administrator", adminRoles, undefined, true],
    ["an owner with no role", [], me.id, true],
    ["someone without the permission", [], undefined, false],
  ])("for %s", (_, myRoles, ownerId, expected) => {
    seedServer(myRoles, { ownerId });
    expect(canBan()).toBe(expected);
  });

  it("is off outside a server", () => {
    seedServer(modRoles, { activeServerId: "@me" });
    expect(canBan()).toBe(false);
  });
});
