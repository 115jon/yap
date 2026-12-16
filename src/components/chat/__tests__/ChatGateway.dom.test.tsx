// @vitest-environment jsdom

import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  initGateway: vi.fn(),
  disconnectGateway: vi.fn(),
  setGatewayUserId: vi.fn(),
  wake: vi.fn(),
  auth: { userId: "user-1" as string | null, isLoaded: true },
  sessionState: "active" as "active" | "unverified" | "signed-out",
}));

vi.mock("@kova/react", () => ({
  useAuth: () => mocks.auth,
}));
vi.mock("@/lib/app-session-recovery", () => ({
  useAppSessionState: () => mocks.sessionState,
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
  mocks.setGatewayUserId.mockClear();
  mocks.auth = { userId: "user-1", isLoaded: true };
  mocks.sessionState = "active";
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

describe("ChatGateway user id going missing", () => {
  it("keeps the connection when the SDK briefly has no user", () => {
    const view = render(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.initGateway).toHaveBeenCalledWith("user-1");

    mocks.auth = { userId: null, isLoaded: true };
    view.rerender(<ChatGateway authenticatedUserId="web" />);
    vi.advanceTimersByTime(10_000);
    expect(mocks.disconnectGateway).not.toHaveBeenCalled();
    expect(mocks.setGatewayUserId).not.toHaveBeenCalledWith(null);

    mocks.auth = { userId: "user-1", isLoaded: true };
    view.rerender(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.initGateway).toHaveBeenCalledOnce();
    view.unmount();
  });

  it("keeps the connection while the SDK loads the session again", () => {
    const view = render(<ChatGateway authenticatedUserId="web" />);
    mocks.auth = { userId: null, isLoaded: false };
    view.rerender(<ChatGateway authenticatedUserId="web" />);
    vi.advanceTimersByTime(10_000);
    expect(mocks.disconnectGateway).not.toHaveBeenCalled();
    view.unmount();
  });

  it("keeps the route's user when the route reruns on the client as web", () => {
    // Credentialed SSR gave the id; the SDK has none yet.
    mocks.auth = { userId: null, isLoaded: true };
    const view = render(<ChatGateway authenticatedUserId="user-1" />);
    expect(mocks.initGateway).toHaveBeenCalledWith("user-1");

    view.rerender(<ChatGateway authenticatedUserId="web" />);
    vi.advanceTimersByTime(10_000);
    expect(mocks.disconnectGateway).not.toHaveBeenCalled();
    expect(mocks.initGateway).toHaveBeenCalledOnce();
    view.unmount();
  });

  it("does not connect before auth settles, even with a route id", () => {
    mocks.auth = { userId: null, isLoaded: false };
    render(<ChatGateway authenticatedUserId="user-1" />);
    expect(mocks.initGateway).not.toHaveBeenCalled();
  });

  it("disconnects when the session is signed out", () => {
    const view = render(<ChatGateway authenticatedUserId="web" />);
    mocks.auth = { userId: null, isLoaded: true };
    view.rerender(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.disconnectGateway).not.toHaveBeenCalled();

    mocks.sessionState = "signed-out";
    view.rerender(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.setGatewayUserId).toHaveBeenLastCalledWith(null);
    vi.advanceTimersByTime(500);
    expect(mocks.disconnectGateway).toHaveBeenCalledOnce();
    view.unmount();
  });

  it("disconnects on a sign-out the SDK has not heard of", () => {
    // Another tab signed out: this tab's SDK still reports its user.
    const view = render(<ChatGateway authenticatedUserId="web" />);
    mocks.sessionState = "signed-out";
    view.rerender(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.setGatewayUserId).toHaveBeenLastCalledWith(null);
    vi.advanceTimersByTime(500);
    expect(mocks.disconnectGateway).toHaveBeenCalledOnce();

    // Signing in again connects again.
    mocks.sessionState = "active";
    view.rerender(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.initGateway).toHaveBeenLastCalledWith("user-1");
    expect(mocks.initGateway).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("connects as the new user when the user changes", () => {
    const view = render(<ChatGateway authenticatedUserId="web" />);
    mocks.auth = { userId: "user-2", isLoaded: true };
    view.rerender(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.initGateway).toHaveBeenLastCalledWith("user-2");
    expect(mocks.setGatewayUserId).toHaveBeenLastCalledWith("user-2");
    view.unmount();
  });
});

describe("ChatGateway held while the account is checked", () => {
  it("keeps the socket as it was through the check, then follows the account it settles on", () => {
    const view = render(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.initGateway).toHaveBeenCalledWith("user-1");

    view.rerender(<ChatGateway authenticatedUserId="web" hold />);
    mocks.auth = { userId: "user-2", isLoaded: true };
    view.rerender(<ChatGateway authenticatedUserId="web" hold />);
    vi.advanceTimersByTime(10_000);
    expect(mocks.initGateway).toHaveBeenCalledOnce();
    expect(mocks.disconnectGateway).not.toHaveBeenCalled();
    expect(mocks.setGatewayUserId).not.toHaveBeenCalledWith("user-2");

    view.rerender(<ChatGateway authenticatedUserId="web" />);
    expect(mocks.initGateway).toHaveBeenLastCalledWith("user-2");
    view.unmount();
  });

  it("lets the socket go when the check outlasts its limit", () => {
    const view = render(<ChatGateway authenticatedUserId="web" hold />);
    view.rerender(<ChatGateway authenticatedUserId="web" hold />);
    vi.advanceTimersByTime(15_000 - 1);
    expect(mocks.disconnectGateway).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    vi.advanceTimersByTime(500);
    expect(mocks.disconnectGateway).toHaveBeenCalledOnce();
    view.unmount();
  });

  it("ends a held socket on a sign-out", () => {
    const view = render(<ChatGateway authenticatedUserId="web" hold />);
    mocks.sessionState = "signed-out";
    view.rerender(<ChatGateway authenticatedUserId="web" hold />);
    vi.advanceTimersByTime(500);
    expect(mocks.disconnectGateway).toHaveBeenCalledOnce();
    view.unmount();
  });
});
