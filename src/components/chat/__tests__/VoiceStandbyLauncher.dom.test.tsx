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
import {
  noteStandbyInteraction,
  resetStandbyGateForTests,
  STANDBY_HIDDEN_GRACE_MS,
  STANDBY_INTERACTION_WINDOW_MS,
  STANDBY_REOPEN_COOLDOWN_MS,
} from "@/lib/voice/standby-gate";
import { clearLastJoinedVoiceChannelsForTests } from "@/lib/voice/voice-standby-targets";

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
  localStorage.clear();
  clearLastJoinedVoiceChannelsForTests();
  resetStandbyGateForTests();
  noteStandbyInteraction();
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

  const claimed = claimVoiceStandby("voice-1", "server", "user-1", true);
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
  await runIdle();
  expect(idle).toHaveLength(0);
  expect(instances).toHaveLength(0);
});

it("warms at most one session, for the channel open here", async () => {
  render(
    <VoiceStandbyLauncher
      standby={{
        ...standby,
        activeChannelId: "voice-2",
        channels: [
          ...standby.channels,
          { id: "voice-2", server_id: "server", channel_type: "voice" },
        ],
        voiceChannelStates: { "voice-1": [member], "voice-2": [member] },
      }}
      bootstrapSettled
    />,
  );
  await runIdle();
  await waitFor(() => expect(instances).toHaveLength(1));
  await runIdle();
  expect(instances).toHaveLength(1);
  expect(instances[0]?.roomSlug).toBe("voice-server-voice-2");
});

it("after a load in a hidden tab, waits for a touch", async () => {
  resetStandbyGateForTests();
  let visibility: DocumentVisibilityState = "hidden";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
  render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
  await runIdle();
  await runIdle();
  expect(instances).toHaveLength(0);

  // Showing the tab later is not use of the page.
  visibility = "visible";
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await runIdle();
  expect(instances).toHaveLength(0);

  await act(async () => {
    window.dispatchEvent(new Event("pointerdown"));
  });
  // Still on an idle moment, not on the touch itself.
  expect(instances).toHaveLength(0);
  await runIdle();
  await waitFor(() => expect(instances).toHaveLength(1));
  vi.restoreAllMocks();
});

it("drops the warm session once the tab stays hidden past the grace", async () => {
  let visibility: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    noteStandbyInteraction();
    render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
    await runIdle();
    await vi.waitFor(() => expect(instances).toHaveLength(1));

    visibility = "hidden";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(STANDBY_HIDDEN_GRACE_MS - 1);
    });
    expect(instances[0]?.disconnect).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(instances[0]?.disconnect).toHaveBeenCalledWith("component-unmount");
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("drops the warm session after a minute untouched and rewarms on the next touch", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    noteStandbyInteraction();
    render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
    await runIdle();
    // The voice chunk loads behind Suspense.
    await vi.waitFor(() => expect(instances).toHaveLength(1));

    await act(async () => {
      vi.advanceTimersByTime(STANDBY_INTERACTION_WINDOW_MS);
    });
    expect(instances[0]?.disconnect).toHaveBeenCalledWith("component-unmount");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    });
    await runIdle();
    // Not before the cooldown since the drop ends.
    expect(instances).toHaveLength(1);
    await act(async () => {
      vi.advanceTimersByTime(STANDBY_REOPEN_COOLDOWN_MS);
    });
    await runIdle();
    await vi.waitFor(() => expect(instances).toHaveLength(2));
    expect(instances[1]?.disconnect).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("warms an occupied server right after boot, with no interaction", async () => {
  resetStandbyGateForTests();
  render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
  expect(instances).toHaveLength(0);
  // The load counts on an idle moment after the bootstrap, not before it.
  await runIdle();
  await runIdle();
  await waitFor(() => expect(instances).toHaveLength(1));
  expect(instances[0]?.roomSlug).toBe("voice-server-voice-1");
});

it("drops the boot warm-up after a minute with no interaction, and counts the load once", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    resetStandbyGateForTests();
    const view = render(
      <VoiceStandbyLauncher standby={standby} bootstrapSettled />,
    );
    await runIdle();
    await runIdle();
    await vi.waitFor(() => expect(instances).toHaveLength(1));

    // vi.waitFor above already moved the fake clock by its polling steps.
    await act(async () => {
      vi.advanceTimersByTime(STANDBY_INTERACTION_WINDOW_MS - 1_000);
    });
    expect(instances[0]?.disconnect).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(instances[0]?.disconnect).toHaveBeenCalledWith("component-unmount");

    // Remounting the shell (a later bootstrap) is not another page load.
    view.unmount();
    render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
    await act(async () => {
      vi.advanceTimersByTime(STANDBY_REOPEN_COOLDOWN_MS);
    });
    await runIdle();
    await runIdle();
    expect(instances).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("does not count a load while offline", async () => {
  resetStandbyGateForTests();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
    await runIdle();
    await runIdle();
    expect(instances).toHaveLength(0);
  } finally {
    vi.restoreAllMocks();
  }
});

it("counts the load only once the account is verified", async () => {
  resetStandbyGateForTests();
  verified.userId = undefined;
  render(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
  await runIdle();
  expect(idle).toHaveLength(0);
  expect(instances).toHaveLength(0);

  await setVerified("user-1");
  await runIdle();
  await runIdle();
  await waitFor(() => expect(instances).toHaveLength(1));
});

it("counts nothing before the chat bootstrap settles", async () => {
  resetStandbyGateForTests();
  const view = render(
    <VoiceStandbyLauncher standby={standby} bootstrapSettled={false} />,
  );
  await runIdle();
  expect(idle).toHaveLength(0);
  expect(instances).toHaveLength(0);

  view.rerender(<VoiceStandbyLauncher standby={standby} bootstrapSettled />);
  await runIdle();
  await runIdle();
  await waitFor(() => expect(instances).toHaveLength(1));
});
