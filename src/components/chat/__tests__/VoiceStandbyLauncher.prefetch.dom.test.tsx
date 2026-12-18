// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadView: vi.fn(() => Promise.resolve({})),
  verified: {
    userId: "user-1" as string | undefined,
    listeners: new Set<() => void>(),
  },
}));

vi.mock("@/stores/chat-store", () => ({
  useChatStore: {
    getState: () => ({
      actions: {
        subscribeVerifiedBootstrap: (listener: () => void) => {
          mocks.verified.listeners.add(listener);
          return () => mocks.verified.listeners.delete(listener);
        },
        peekVerifiedBootstrapSession: (userId: string) =>
          mocks.verified.userId === userId ? {} : undefined,
      },
    }),
  },
}));
vi.mock("../voice-channel-view-chunk", () => ({
  loadVoiceChannelView: mocks.loadView,
}));
// The standby host never arrives here: these tests are about the view.
vi.mock("../voice-standby-host-chunk", () => ({
  loadVoiceStandbyHost: () => new Promise(() => undefined),
}));

import { ChunkLoadError } from "@/lib/load-chunk";
import { resetStandbyGateForTests } from "@/lib/voice/standby-gate";
import { VoiceStandbyLauncher } from "../VoiceStandbyLauncher";
import { resetVoiceViewPrefetchForTests } from "../voice-view-prefetch";

const standby = {
  serverId: "server",
  joinedChannelId: null as string | null,
  activeChannelId: "text-1",
  channels: [
    { id: "text-1", server_id: "server", channel_type: "text" },
    { id: "voice-1", server_id: "server", channel_type: "voice" },
  ],
  voiceChannelStates: {},
  user: { id: "user-1", username: "ada" },
};

let idle: Array<() => void> = [];
const runIdle = () =>
  act(async () => {
    const pending = idle;
    idle = [];
    for (const callback of pending) callback();
  });
const setConnection = (connection: unknown) =>
  Object.defineProperty(navigator, "connection", {
    value: connection,
    configurable: true,
  });

beforeEach(() => {
  idle = [];
  mocks.verified.userId = "user-1";
  vi.clearAllMocks();
  mocks.loadView.mockImplementation(() => Promise.resolve({}));
  resetVoiceViewPrefetchForTests();
  resetStandbyGateForTests();
  vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
    idle.push(callback);
    return idle.length;
  });
  vi.stubGlobal("cancelIdleCallback", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "connection");
});

describe("idle prefetch of the voice view", () => {
  it("fetches the view once, at idle, after the verified bootstrap", async () => {
    render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
    expect(mocks.loadView).not.toHaveBeenCalled();

    await runIdle();

    expect(mocks.loadView).toHaveBeenCalledOnce();
  });

  it("waits for the bootstrap and for the account's verified session", async () => {
    mocks.verified.userId = undefined;
    const view = render(
      <VoiceStandbyLauncher standby={standby} bootstrapSettled={false} />,
    );
    await runIdle();
    view.rerender(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
    await runIdle();
    expect(mocks.loadView).not.toHaveBeenCalled();

    act(() => {
      mocks.verified.userId = "user-1";
      for (const listener of [...mocks.verified.listeners]) listener();
    });
    await runIdle();

    expect(mocks.loadView).toHaveBeenCalledOnce();
  });

  it("fetches nothing for a server without a voice channel", async () => {
    const textOnly = {
      ...standby,
      channels: [{ id: "text-1", server_id: "server", channel_type: "text" }],
    };
    const view = render(
      <VoiceStandbyLauncher standby={textOnly} bootstrapSettled />,
    );
    await runIdle();
    view.rerender(
      <VoiceStandbyLauncher
        standby={{ ...standby, serverId: "@me" }}
        bootstrapSettled
      />,
    );
    await runIdle();

    expect(mocks.loadView).not.toHaveBeenCalled();
  });

  it("fetches nothing while data saver is on", async () => {
    setConnection({ saveData: true });
    render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
    await runIdle();

    expect(mocks.loadView).not.toHaveBeenCalled();
  });

  it("fetches once per page load, not again for a later mount", async () => {
    const first = render(
      <VoiceStandbyLauncher standby={standby} bootstrapSettled />,
    );
    await runIdle();
    first.unmount();
    render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
    await runIdle();

    expect(mocks.loadView).toHaveBeenCalledOnce();
  });

  it("ignores a chunk that is gone after a deploy", async () => {
    mocks.loadView.mockImplementation(() =>
      Promise.reject(new ChunkLoadError()),
    );
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);

    render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
    await runIdle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off("unhandledRejection", unhandled);

    expect(mocks.loadView).toHaveBeenCalledOnce();
    expect(unhandled).not.toHaveBeenCalled();
  });
});
