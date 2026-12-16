// @vitest-environment jsdom

import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { instances, FakeSFU, verified } = vi.hoisted(() => {
  const instances: FakeSFU[] = [];
  class FakeSFU {
    readonly connect = vi.fn();
    readonly disconnect = vi.fn();
    readonly publishTracksIf = vi.fn(async () => true);
    readonly getMicrophoneTrackName = vi.fn(() => "cam-audio-self");
    readonly getPublishedTrack = vi.fn(() => null);
    readonly setPublishedTrackEnabled = vi.fn(() => true);
    readonly republishTrack = vi.fn(() => false);
    constructor(readonly roomSlug: string) {
      instances.push(this);
    }
  }
  const verified = {
    userId: "user-1" as string | undefined,
    listeners: new Set<() => void>(),
  };
  return { instances, FakeSFU, verified };
});

vi.mock("@/lib/sfu-client", () => ({ SFUClient: FakeSFU }));
vi.mock("@/lib/console-logger", () => ({
  clog: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/lib/voice/standby-audio", () => ({
  createSilentAudioTrack: () => ({
    track: { id: "silence", kind: "audio", stop: vi.fn() },
    stream: { getAudioTracks: () => [], getTracks: () => [] },
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  }),
}));
vi.mock("@/lib/local-media-manager", () => ({
  createLocalMediaOwner: () => ({}),
  releaseLocalStream: vi.fn(),
}));
vi.mock("@/stores/chat-store", () => ({
  useChatStore: {
    getState: () => ({
      actions: {
        subscribeVerifiedBootstrap: (listener: () => void) => {
          verified.listeners.add(listener);
          return () => verified.listeners.delete(listener);
        },
        peekVerifiedBootstrapSession: (userId: string) =>
          verified.userId === userId ? {} : undefined,
      },
    }),
  },
}));

import { VoiceStandbyLauncher } from "../VoiceStandbyLauncher";
import {
  claimVoiceStandby,
  resetVoiceStandbyForTests,
} from "@/lib/voice/voice-standby";

const member = { user_id: "other", connected: true };
const standby = {
  serverId: "server",
  joinedChannelId: null as string | null,
  // A text route: the active channel is not the occupied voice one.
  activeChannelId: "text-1",
  channels: [
    { id: "text-1", server_id: "server", channel_type: "text" },
    { id: "voice-1", server_id: "server", channel_type: "voice" },
  ],
  voiceChannelStates: { "voice-1": [member] },
  user: { id: "user-1", username: "ada" },
};

let idle: Array<() => void> = [];
const runIdle = () =>
  act(async () => {
    const pending = idle;
    idle = [];
    for (const callback of pending) callback();
  });
const setVerified = (userId: string | undefined) =>
  act(() => {
    verified.userId = userId;
    for (const listener of [...verified.listeners]) listener();
  });

beforeEach(() => {
  resetVoiceStandbyForTests();
  instances.length = 0;
  idle = [];
  verified.userId = "user-1";
  vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
    idle.push(callback);
    return idle.length;
  });
  vi.stubGlobal("cancelIdleCallback", vi.fn());
});

afterEach(() => vi.unstubAllGlobals());

it("warms an occupied channel from a text route, so a join claims it without a second dial", async () => {
  const view = render(
    <VoiceStandbyLauncher standby={standby} bootstrapSettled />,
  );
  expect(instances).toHaveLength(0);
  await runIdle();
  await waitFor(() => expect(instances).toHaveLength(1));
  expect(instances[0]?.roomSlug).toBe("voice-server-voice-1");
  expect(instances[0]?.connect).toHaveBeenCalledWith(
    expect.anything(),
    undefined,
    "user-1",
    "ada",
    null,
    undefined,
    expect.objectContaining({ standby: true, channelId: "voice-1" }),
  );

  const claimed = claimVoiceStandby("voice-1", "server", true);
  expect(claimed?.sfu).toBe(instances[0]);
  expect(instances).toHaveLength(1);
  expect(instances[0]?.connect).toHaveBeenCalledOnce();
  view.unmount();
  // Unmounting the shell does not undo a claimed session.
  expect(instances[0]?.disconnect).not.toHaveBeenCalled();
});

it("waits for the chat bootstrap to settle and for an idle moment", async () => {
  const view = render(
    <VoiceStandbyLauncher standby={standby} bootstrapSettled={false} />,
  );
  await runIdle();
  expect(idle).toHaveLength(0);
  expect(instances).toHaveLength(0);

  view.rerender(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
  expect(instances).toHaveLength(0);
  await runIdle();
  await waitFor(() => expect(instances).toHaveLength(1));
});

it("never warms for an account whose session is not verified", async () => {
  verified.userId = undefined;
  render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
  await runIdle();
  expect(idle).toHaveLength(0);
  expect(instances).toHaveLength(0);
});

it("tears warm sessions down when the account's session is lost", async () => {
  render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
  await runIdle();
  await waitFor(() => expect(instances).toHaveLength(1));

  await setVerified(undefined);

  expect(instances[0]?.disconnect).toHaveBeenCalledWith("component-unmount");
});

it("warms nothing while no channel is occupied", async () => {
  render(
    <VoiceStandbyLauncher
      standby={{ ...standby, voiceChannelStates: {} }}
      bootstrapSettled
    />,
  );
  await runIdle();
  expect(idle).toHaveLength(0);
  expect(instances).toHaveLength(0);
});
