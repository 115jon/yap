// @vitest-environment jsdom

import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  initGateway: vi.fn(),
  disconnectGateway: vi.fn(),
  setGatewayUserId: vi.fn(),
  wake: vi.fn(),
}));

vi.mock("@kova/react", () => ({
  useAuth: () => ({ userId: "user-1", isLoaded: true }),
}));
vi.mock("@/lib/desktop-auth", () => ({
  getDesktopAuthHandoffToken: () => null,
}));
vi.mock("@/lib/realtime-socket/page-wake", () => ({
  onPageWake: () => () => undefined,
}));
vi.mock("@/stores/chat-store", () => {
  const gateway = {
    initGateway: mocks.initGateway,
    disconnectGateway: mocks.disconnectGateway,
    setGatewayUserId: mocks.setGatewayUserId,
    wake: mocks.wake,
  };
  const state = { gateway };
  const useChatStore = Object.assign(
    <T,>(selector: (s: typeof state) => T): T => selector(state),
    { getState: () => state },
  );
  return { useChatStore };
});

import { ChatGateway } from "../ChatGateway";

beforeEach(() => {
  vi.useFakeTimers();
  mocks.initGateway.mockClear();
  mocks.disconnectGateway.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ChatGateway disconnect grace", () => {
  it("disconnects 500ms after an unmount that nothing replaces", () => {
    const { unmount } = render(<ChatGateway authenticatedUserId="web" />);
    unmount();

    vi.advanceTimersByTime(499);
    expect(mocks.disconnectGateway).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(mocks.disconnectGateway).toHaveBeenCalledOnce();
  });

  it("keeps the connection when another instance mounts within the grace", () => {
    const a = render(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.initGateway).toHaveBeenCalledWith("user-1");

    // The layout moves in the tree: a unmounts, b mounts, in the same commit.
    a.unmount();
    vi.advanceTimersByTime(100);
    const b = render(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.initGateway).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(10_000);
    expect(mocks.disconnectGateway).not.toHaveBeenCalled();

    // The surviving instance still disconnects when it goes.
    b.unmount();
    vi.advanceTimersByTime(500);
    expect(mocks.disconnectGateway).toHaveBeenCalledOnce();
  });
});
