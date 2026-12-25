// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { silencePause, silenceResume } = vi.hoisted(() => ({
  silencePause: vi.fn(),
  silenceResume: vi.fn(),
}));
const { instances, FakeSFU, micTrack, silenceTrack } = vi.hoisted(() => {
  const instances: FakeSFU[] = [];
  const micTrack = {
    id: "mic",
    kind: "audio",
    enabled: true,
    stop: vi.fn(),
  };
  const silenceTrack = {
    id: "silence",
    kind: "audio",
    enabled: true,
    stop: vi.fn(),
  };
  class FakeSFU {
    static publishFails = false;
    readonly connect = vi.fn();
    readonly disconnect = vi.fn();
    readonly canPromoteEarly = vi.fn(() => true);
    readonly promoteStandbyEarly = vi.fn(() => true);
    readonly published = new Map<string, { enabled: boolean; id: string }>();
    readonly publishTracksIf = vi.fn(
      async (
        stream: {
          getAudioTracks: () => Array<{ enabled: boolean; id: string }>;
        },
        _prefix: string,
        stillCurrent: () => boolean,
      ) => {
        if (FakeSFU.publishFails) throw new Error("publish failed");
        if (!stillCurrent()) return false;
        const track = stream.getAudioTracks()[0];
        if (track) this.published.set("cam-audio-self", track);
        return true;
      },
    );
    readonly replaceTrack = vi.fn(
      async (
        trackName: string,
        track: { enabled: boolean; id: string } | null,
      ) => {
        if (track) this.published.set(trackName, track);
        else this.published.delete(trackName);
        return true;
      },
    );
    readonly getPublishedTrack = vi.fn(
      (trackName: string) => this.published.get(trackName) ?? null,
    );
    readonly getMicrophoneTrackName = vi.fn(() => "cam-audio-self");
    readonly republishTrack = vi.fn((trackName: string) =>
      this.published.has(trackName),
    );
    readonly setPublishedTrackEnabled = vi.fn(
      (trackName: string, enabled: boolean) => {
        const track = this.published.get(trackName);
        if (!track) return false;
        track.enabled = enabled;
        return true;
      },
    );

    readonly handlers = new Map<string, (data: unknown) => void>();
    readonly on = vi.fn((event: string, handler: (data: unknown) => void) => {
      this.handlers.set(event, handler);
      return () => this.handlers.delete(event);
    });

    constructor() {
      instances.push(this);
    }
  }
  return { instances, FakeSFU, micTrack, silenceTrack };
});

const appSession = vi.hoisted(() => ({
  state: "active" as "active" | "unverified" | "signed-out",
  listeners: new Set<() => void>(),
}));

vi.mock("@/lib/app-session-recovery", () => ({
  getAppSessionState: () => appSession.state,
  subscribeAppSessionState: (listener: () => void) => {
    appSession.listeners.add(listener);
    return () => appSession.listeners.delete(listener);
  },
}));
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
    track: silenceTrack,
    stream: {
      getAudioTracks: () => [silenceTrack],
      getTracks: () => [silenceTrack],
    },
    stop: vi.fn(() => silenceTrack.stop()),
    pause: silencePause,
    resume: silenceResume,
  }),
}));

vi.mock("@/lib/local-media-manager", () => ({
  createLocalMediaOwner: () => ({}),
  releaseLocalStream: vi.fn(),
  startEarlyMic: vi.fn(async () => ({
    getAudioTracks: () => [micTrack],
    getTracks: () => [micTrack],
  })),
}));
vi.mock("@/stores/useVoiceSettingsStore", () => ({
  useVoiceSettingsStore: {
    getState: () => ({
      getSettings: () => ({
        inputDeviceId: "default",
        inputDeviceLabel: "",
        inputDeviceGroupId: "",
        noiseSuppression: true,
        echoCancellation: true,
        autoSensitivity: true,
        streamHighFidelity: false,
        noiseReductionEnabled: false,
        noiseReductionProvider: "rnnoise",
      }),
    }),
  },
}));

import { releaseLocalStream, startEarlyMic } from "@/lib/local-media-manager";
import {
  PUBLICATION_STALE_AFTER_MS,
  SFU_TRACK_INACTIVITY_GC_MS,
} from "@ralph/voice-media";
import {
  STANDBY_KEEPALIVE_FIRST_PULSE_MS,
  STANDBY_KEEPALIVE_PULSE_MS,
} from "@/lib/voice/standby-keepalive";
import {
  claimVoiceStandby,
  EARLY_PROMOTE_VIEW_WAIT_MS,
  markVoiceChannelJoining,
  holdVoiceStandby,
  retireVoiceStandby,
  resetVoiceStandbyForTests,
  setClaimedVoiceAudible,
  useOccupiedVoiceStandby,
  VOICE_STANDBY_STORAGE_KEY,
} from "@/lib/voice/voice-standby";
import {
  cancelUnadoptedEarlyPromote,
  isStandbyWarm,
  promoteWarmStandbyOnActivation,
} from "@/lib/voice/standby-registry";
import {
  noteStandbyInteraction,
  resetStandbyGateForTests,
  STANDBY_HIDDEN_GRACE_MS,
  STANDBY_INTERACTION_WINDOW_MS,
  STANDBY_REOPEN_COOLDOWN_MS,
} from "@/lib/voice/standby-gate";
import {
  clearLastJoinedVoiceChannelsForTests,
  rememberJoinedVoiceChannel,
} from "@/lib/voice/voice-standby-targets";

function setAppSessionState(state: typeof appSession.state): void {
  appSession.state = state;
  for (const listener of [...appSession.listeners]) listener();
}

const profile = {
  channelId: "channel",
  serverId: "server",
  roomSlug: "voice-server-channel",
  userId: "user-1",
  name: "Ada",
  username: "ada",
  displayName: null,
};

async function flush(): Promise<void> {
  for (let step = 0; step < 8; step += 1) await Promise.resolve();
}

describe("voice standby", () => {
  beforeEach(() => {
    appSession.state = "active";
    FakeSFU.publishFails = false;
    resetVoiceStandbyForTests();
    instances.length = 0;
    micTrack.enabled = true;
    vi.clearAllMocks();
    localStorage.clear();
    clearLastJoinedVoiceChannelsForTests();
    resetStandbyGateForTests();
    noteStandbyInteraction();
  });

  it("warms with published silence and never opens the microphone", async () => {
    const first = holdVoiceStandby(profile);
    const second = holdVoiceStandby(profile);
    await flush();

    expect(instances).toHaveLength(1);
    expect(instances[0]?.connect).toHaveBeenCalledWith(
      "Ada",
      undefined,
      "user-1",
      "ada",
      null,
      undefined,
      expect.objectContaining({ standby: true }),
    );
    const firstStream = instances[0]?.publishTracksIf.mock.calls[0]?.[0] as {
      getAudioTracks: () => Array<{ enabled: boolean; id: string }>;
    };
    expect(firstStream.getAudioTracks()[0]?.id).toBe("silence");
    expect(instances[0]?.published.get("cam-audio-self")?.id).toBe("silence");
    // Browsing a server must never light the microphone indicator, and the
    // negotiated silence sits paused (no audio thread, no RTP) until a join.
    expect(startEarlyMic).not.toHaveBeenCalled();
    expect(silencePause).toHaveBeenCalledOnce();
    expect(silenceResume).not.toHaveBeenCalled();
    expect(silenceTrack.stop).not.toHaveBeenCalled();

    first.release();
    expect(instances[0]?.disconnect).not.toHaveBeenCalled();
    second.release();
    expect(instances[0]?.disconnect).toHaveBeenCalledWith("component-unmount");
    expect(silenceTrack.stop).toHaveBeenCalled();
  });

  const recovery = (stage: string) =>
    instances[0].handlers.get("audio-recovery")?.({ stage });

  it("drops a prepared session that cannot connect", () => {
    holdVoiceStandby(profile);
    recovery("gave-up");

    expect(instances[0].disconnect).toHaveBeenCalledOnce();
    expect(claimVoiceStandby("channel", "server", "user-1", true)).toBeNull();
  });

  it("claims one that is being replaced, and leaves a claimed one to the call", () => {
    holdVoiceStandby(profile);
    recovery("still-trying");

    expect(
      claimVoiceStandby("channel", "server", "user-1", true),
    ).not.toBeNull();
    recovery("gave-up");
    expect(instances[0].disconnect).not.toHaveBeenCalled();
  });

  it("claim keeps the session and leaves the silence for the join's capture", async () => {
    const held = holdVoiceStandby(profile);
    await flush();

    const claimed = claimVoiceStandby("channel", "server", "user-1", true);
    expect(claimed?.sfu).toBe(instances[0]);
    expect(silenceResume).toHaveBeenCalledOnce();
    expect(startEarlyMic).not.toHaveBeenCalled();
    expect(setClaimedVoiceAudible("channel", "server", false)).toBe(true);
    expect(setClaimedVoiceAudible("channel", "server", true)).toBe(true);
    await flush();
    // Silence is not a microphone: mute/unmute leave its sender alone.
    expect(instances[0]?.replaceTrack).not.toHaveBeenCalled();
    expect(instances[0]?.setPublishedTrackEnabled).not.toHaveBeenCalled();
    expect(instances[0]?.published.get("cam-audio-self")?.id).toBe("silence");

    held.release();
    expect(instances[0]?.disconnect).not.toHaveBeenCalled();

    const duringJoin = holdVoiceStandby(profile);
    expect(duringJoin.session).toBeNull();
    expect(instances).toHaveLength(1);
    duringJoin.release();
  });

  describe("promote on a completed activation", () => {
    const activation = {
      channelId: "channel",
      serverId: "server",
      userId: "user-1",
      selfMute: false,
      selfDeaf: false,
    };

    afterEach(() => {
      vi.useRealTimers();
    });

    it("promotes once and the view adopts the promoting session", async () => {
      holdVoiceStandby(profile);
      await flush();

      expect(promoteWarmStandbyOnActivation(activation)).toBe(true);
      expect(instances[0]?.promoteStandbyEarly).toHaveBeenCalledOnce();
      expect(instances[0]?.promoteStandbyEarly).toHaveBeenCalledWith({
        selfMute: false,
        selfDeaf: false,
      });
      // The silence flows before the room is told, as for any claim.
      expect(silenceResume).toHaveBeenCalledOnce();

      const adopted = claimVoiceStandby("channel", "server", "user-1", true);
      expect(adopted?.sfu).toBe(instances[0]);
      expect(adopted?.earlyPromoted).toBe(true);
      expect(instances[0]?.promoteStandbyEarly).toHaveBeenCalledOnce();
      expect(instances).toHaveLength(1);
      expect(instances[0]?.disconnect).not.toHaveBeenCalled();
    });

    it("sends one promote for a double activation", async () => {
      holdVoiceStandby(profile);
      await flush();

      expect(promoteWarmStandbyOnActivation(activation)).toBe(true);
      expect(promoteWarmStandbyOnActivation(activation)).toBe(false);
      expect(instances[0]?.promoteStandbyEarly).toHaveBeenCalledOnce();
    });

    it("leaves a cold channel to today's path", async () => {
      expect(promoteWarmStandbyOnActivation(activation)).toBe(false);

      holdVoiceStandby(profile);
      await flush();
      // Another account, or a channel that is already joining: not promoted.
      expect(
        promoteWarmStandbyOnActivation({ ...activation, userId: "user-2" }),
      ).toBe(false);
      markVoiceChannelJoining("channel", "server");
      expect(promoteWarmStandbyOnActivation(activation)).toBe(false);
      expect(instances[0]?.promoteStandbyEarly).not.toHaveBeenCalled();
      expect(silenceResume).not.toHaveBeenCalled();
    });

    it("promotes nothing when the session is no longer a standby", async () => {
      holdVoiceStandby(profile);
      await flush();
      instances[0]?.canPromoteEarly.mockReturnValue(false);

      expect(promoteWarmStandbyOnActivation(activation)).toBe(false);
      // Not claimed either: the view's normal claim still finds it.
      expect(
        claimVoiceStandby("channel", "server", "user-1", true)?.earlyPromoted,
      ).toBeFalsy();
    });

    it("ends a promotion nobody adopted when another row is activated", async () => {
      holdVoiceStandby(profile);
      await flush();
      expect(promoteWarmStandbyOnActivation(activation)).toBe(true);

      cancelUnadoptedEarlyPromote({ channelId: "other", serverId: "server" });

      expect(instances[0]?.disconnect).toHaveBeenCalledWith(
        "component-unmount",
      );
      expect(silenceTrack.stop).toHaveBeenCalled();
      expect(isStandbyWarm("channel", "server")).toBe(false);
      // Nothing is left to adopt: a later join is cold, as today.
      expect(claimVoiceStandby("channel", "server", "user-1", true)).toBeNull();
    });

    it("keeps the promotion when the same row is activated again", async () => {
      holdVoiceStandby(profile);
      await flush();
      expect(promoteWarmStandbyOnActivation(activation)).toBe(true);

      cancelUnadoptedEarlyPromote({ channelId: "channel", serverId: "server" });

      expect(instances[0]?.disconnect).not.toHaveBeenCalled();
      expect(
        claimVoiceStandby("channel", "server", "user-1", true)?.earlyPromoted,
      ).toBe(true);
    });

    it("leaves when no view takes the promotion over in time", async () => {
      vi.useFakeTimers();
      holdVoiceStandby(profile);
      await flush();
      expect(promoteWarmStandbyOnActivation(activation)).toBe(true);

      vi.advanceTimersByTime(EARLY_PROMOTE_VIEW_WAIT_MS - 1);
      expect(instances[0]?.disconnect).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(instances[0]?.disconnect).toHaveBeenCalledWith(
        "component-unmount",
      );
      expect(claimVoiceStandby("channel", "server", "user-1", true)).toBeNull();
    });

    it("keeps a session the view adopts after six seconds", async () => {
      vi.useFakeTimers();
      holdVoiceStandby(profile);
      await flush();
      expect(promoteWarmStandbyOnActivation(activation)).toBe(true);

      vi.advanceTimersByTime(6_000);
      expect(
        claimVoiceStandby("channel", "server", "user-1", true)?.earlyPromoted,
      ).toBe(true);
      vi.advanceTimersByTime(EARLY_PROMOTE_VIEW_WAIT_MS);

      expect(instances[0]?.disconnect).not.toHaveBeenCalled();
      expect(isStandbyWarm("channel", "server")).toBe(true);
    });

    it("keeps an adopted session past the wait", async () => {
      vi.useFakeTimers();
      holdVoiceStandby(profile);
      await flush();
      expect(promoteWarmStandbyOnActivation(activation)).toBe(true);
      claimVoiceStandby("channel", "server", "user-1", true);

      vi.advanceTimersByTime(EARLY_PROMOTE_VIEW_WAIT_MS * 2);
      cancelUnadoptedEarlyPromote();

      expect(instances[0]?.disconnect).not.toHaveBeenCalled();
    });
  });

  describe("published silence liveness", () => {
    let now = 0;

    beforeEach(() => {
      now = 1_000;
      vi.spyOn(performance, "now").mockImplementation(() => now);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("keeps the standby track when the join comes before the SFU could drop it", async () => {
      const held = holdVoiceStandby(profile);
      await flush();
      now += PUBLICATION_STALE_AFTER_MS - 1;

      claimVoiceStandby("channel", "server", "user-1", true);

      expect(silenceResume).toHaveBeenCalledOnce();
      expect(instances[0]?.republishTrack).not.toHaveBeenCalled();
      held.release();
    });

    it("republishes a standby track idle past the SFU's inactivity limit", async () => {
      const held = holdVoiceStandby(profile);
      await flush();
      // Browsing the landing for longer than the SFU keeps a silent track.
      now += SFU_TRACK_INACTIVITY_GC_MS + 15_000;

      const claimed = claimVoiceStandby("channel", "server", "user-1", true);

      expect(claimed?.sfu).toBe(instances[0]);
      expect(silenceResume).toHaveBeenCalledOnce();
      expect(instances[0]?.republishTrack).toHaveBeenCalledExactlyOnceWith(
        "cam-audio-self",
      );
      // Still no microphone: the join's capture replaces the silence on the
      // new publication, exactly like a fresh standby.
      expect(startEarlyMic).not.toHaveBeenCalled();
      expect(instances[0]?.published.get("cam-audio-self")?.id).toBe("silence");
      held.release();
    });

    it("measures idle from the pause, not from when the standby was created", async () => {
      const held = holdVoiceStandby(profile);
      // The push takes a while; the clock starts once the silence pauses.
      now += 10_000;
      await flush();
      expect(silencePause).toHaveBeenCalledOnce();
      now += PUBLICATION_STALE_AFTER_MS - 1;

      claimVoiceStandby("channel", "server", "user-1", true);

      expect(instances[0]?.republishTrack).not.toHaveBeenCalled();
      held.release();
    });
  });

  describe("keep-alive pulses on the held standby", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      silenceResume.mockResolvedValue(true);
      // The gate window runs on the fake clock from here.
      noteStandbyInteraction();
    });

    afterEach(() => {
      silenceResume.mockReset();
      vi.useRealTimers();
    });

    const advance = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
    };

    it("keeps the track alive across the SFU limit, so a late claim republishes nothing", async () => {
      const held = holdVoiceStandby(profile);
      await flush();
      expect(silencePause).toHaveBeenCalledOnce();

      await advance(STANDBY_KEEPALIVE_FIRST_PULSE_MS);
      expect(silenceResume).toHaveBeenCalledOnce();
      await advance(STANDBY_KEEPALIVE_PULSE_MS);
      expect(silencePause).toHaveBeenCalledTimes(2);
      await advance(56_000 - STANDBY_KEEPALIVE_FIRST_PULSE_MS);
      // Pulses at 16 s and 36 s: the idle clock restarted at the last one.
      expect(silenceResume).toHaveBeenCalledTimes(2);

      claimVoiceStandby("channel", "server", "user-1", true);

      expect(instances[0]?.republishTrack).not.toHaveBeenCalled();
      held.release();
    });

    it("republishes at 56 s when the context never runs, as without pulses", async () => {
      silenceResume.mockResolvedValue(false);
      const held = holdVoiceStandby(profile);
      await flush();

      await advance(56_000);
      claimVoiceStandby("channel", "server", "user-1", true);

      expect(instances[0]?.republishTrack).toHaveBeenCalledOnce();
      held.release();
    });

    it("leaves the claimed silence running when the claim lands mid-pulse", async () => {
      const held = holdVoiceStandby(profile);
      await flush();
      await advance(STANDBY_KEEPALIVE_FIRST_PULSE_MS + 50);
      expect(silenceResume).toHaveBeenCalledOnce();

      claimVoiceStandby("channel", "server", "user-1", true);
      await advance(120_000);

      expect(silencePause).toHaveBeenCalledOnce();
      // The pulse's resume and the claim's own.
      expect(silenceResume).toHaveBeenCalledTimes(2);
      held.release();
    });

    it("stops pulsing once the standby is released", async () => {
      const held = holdVoiceStandby(profile);
      await flush();
      held.release();

      await advance(120_000);

      expect(silenceResume).not.toHaveBeenCalled();
    });

    it("stops pulsing when the app session drops the standby", async () => {
      holdVoiceStandby(profile);
      await flush();
      setAppSessionState("signed-out");

      await advance(120_000);

      expect(silenceResume).not.toHaveBeenCalled();
    });
  });

  it("mutes the microphone the join published without swapping back to silence", async () => {
    const held = holdVoiceStandby(profile);
    await flush();
    claimVoiceStandby("channel", "server", "user-1", true);
    const sfu = instances[0];
    sfu?.published.set("cam-audio-self", micTrack);

    expect(setClaimedVoiceAudible("channel", "server", false)).toBe(true);
    await flush();

    expect(sfu?.replaceTrack).not.toHaveBeenCalled();
    expect(sfu?.published.get("cam-audio-self")?.id).toBe("mic");
    expect(sfu?.setPublishedTrackEnabled).toHaveBeenCalledWith(
      "cam-audio-self",
      false,
    );
    held.release();
  });

  it("retiring a claim releases its media owner and stops the silence", async () => {
    const held = holdVoiceStandby(profile);
    await flush();
    claimVoiceStandby("channel", "server", "user-1", true);
    retireVoiceStandby("channel", "server");

    expect(releaseLocalStream).toHaveBeenCalled();
    expect(silenceTrack.stop).toHaveBeenCalled();
    expect(setClaimedVoiceAudible("channel", "server", true)).toBe(false);
    held.release();
    expect(instances[0]?.disconnect).not.toHaveBeenCalled();
  });

  it("can be switched off per browser", () => {
    localStorage.setItem(VOICE_STANDBY_STORAGE_KEY, "off");
    try {
      expect(holdVoiceStandby(profile).session).toBeNull();
      expect(instances).toHaveLength(0);
    } finally {
      localStorage.removeItem(VOICE_STANDBY_STORAGE_KEY);
    }
    expect(holdVoiceStandby(profile).session).not.toBeNull();
  });

  it("does not block warming when nothing was claimed", () => {
    expect(claimVoiceStandby("channel", "server", "user-1", true)).toBeNull();
    const held = holdVoiceStandby(profile);
    expect(held.session).not.toBeNull();
    held.release();
  });

  it("blocks a second warm session while a cold join is in progress", () => {
    markVoiceChannelJoining("channel", "server");
    expect(holdVoiceStandby(profile).session).toBeNull();
    retireVoiceStandby("channel", "server");
    expect(holdVoiceStandby(profile).session).not.toBeNull();
  });

  describe("which channel stays warm", () => {
    const member = { user_id: "other", connected: true };
    const input = {
      serverId: "server",
      joinedChannelId: null as string | null,
      activeChannelId: "b" as string | null,
      channels: [
        { id: "a", server_id: "server", channel_type: "voice" },
        { id: "b", server_id: "server", channel_type: "voice" },
        { id: "c", server_id: "server", channel_type: "voice" },
      ],
      voiceChannelStates: { a: [member], b: [member], c: [member] },
      user: { id: "user-1", username: "ada" },
    };
    const warmedChannel = (index: number) =>
      (
        instances[index]?.connect.mock.calls[0]?.[6] as
          | { channelId?: string }
          | undefined
      )?.channelId;

    it("keeps one warm session, for the occupied channel open here", async () => {
      const hook = renderHook(
        (props: typeof input) => useOccupiedVoiceStandby(props),
        { initialProps: input },
      );
      await flush();
      expect(instances).toHaveLength(1);
      expect(warmedChannel(0)).toBe("b");

      hook.rerender({ ...input, activeChannelId: "c" });
      await flush();

      expect(instances[0]?.disconnect).toHaveBeenCalledWith(
        "component-unmount",
      );
      expect(instances).toHaveLength(2);
      expect(warmedChannel(1)).toBe("c");
      hook.unmount();
    });

    it("warms the channel last joined here from a text route", async () => {
      rememberJoinedVoiceChannel("user-1", "server", "c");
      const hook = renderHook(() =>
        useOccupiedVoiceStandby({ ...input, activeChannelId: "text" }),
      );
      await flush();

      expect(instances).toHaveLength(1);
      expect(warmedChannel(0)).toBe("c");
      hook.unmount();
    });
    it("ranks only the signed-in account's last joined channel", async () => {
      rememberJoinedVoiceChannel("user-2", "server", "c");
      const textRoute = { ...input, activeChannelId: "text" };
      const hook = renderHook(
        (props: typeof textRoute) => useOccupiedVoiceStandby(props),
        { initialProps: textRoute },
      );
      await flush();
      expect(warmedChannel(0)).toBe("a");

      hook.rerender({
        ...textRoute,
        user: { id: "user-2", username: "bea" },
      });
      await flush();
      expect(warmedChannel(1)).toBe("c");
      hook.unmount();
    });
  });

  it("hands a warm channel to a different account only through a new session", async () => {
    const member = { user_id: "other", connected: true };
    const input = {
      serverId: "server",
      joinedChannelId: null as string | null,
      activeChannelId: null as string | null,
      channels: [{ id: "a", server_id: "server", channel_type: "voice" }],
      voiceChannelStates: { a: [member] },
      user: { id: "user-1", username: "ada" },
    };
    const hook = renderHook(
      (props: typeof input) => useOccupiedVoiceStandby(props),
      { initialProps: input },
    );
    await flush();
    expect(instances).toHaveLength(1);

    hook.rerender({ ...input, user: { id: "user-2", username: "bob" } });
    await flush();

    expect(instances[0]?.disconnect).toHaveBeenCalledWith("component-unmount");
    expect(instances).toHaveLength(2);
    expect(instances[1]?.connect).toHaveBeenCalledWith(
      "bob",
      undefined,
      "user-2",
      "bob",
      null,
      undefined,
      expect.objectContaining({ standby: true }),
    );
    hook.unmount();
  });

  it("tells the sidebar which channels are warm", async () => {
    expect(isStandbyWarm("channel", "server")).toBe(false);
    const held = holdVoiceStandby(profile);
    await flush();
    expect(isStandbyWarm("channel", "server")).toBe(true);
    held.release();
    expect(isStandbyWarm("channel", "server")).toBe(false);

    holdVoiceStandby(profile);
    await flush();
    claimVoiceStandby("channel", "server", "user-1", true);
    expect(isStandbyWarm("channel", "server")).toBe(true);
    retireVoiceStandby("channel", "server");
    expect(isStandbyWarm("channel", "server")).toBe(false);
  });

  it("is warm only once negotiated, and not after a failed warm-up", async () => {
    const held = holdVoiceStandby(profile);
    // Connecting is not warm yet: a join intent still fetches its tickets.
    expect(isStandbyWarm("channel", "server")).toBe(false);
    await flush();
    expect(isStandbyWarm("channel", "server")).toBe(true);
    held.release();

    FakeSFU.publishFails = true;
    try {
      const failing = holdVoiceStandby({ ...profile, channelId: "other" });
      await flush();
      expect(failing.session).not.toBeNull();
      // A dead standby must not stop a join intent from fetching tickets.
      expect(isStandbyWarm("other", "server")).toBe(false);
      failing.release();
    } finally {
      FakeSFU.publishFails = false;
    }
  });

  it("never hands one account's warm session to another", async () => {
    const first = holdVoiceStandby(profile);
    await flush();
    expect(instances).toHaveLength(1);

    const other = holdVoiceStandby({ ...profile, userId: "user-2" });

    expect(instances[0]?.disconnect).toHaveBeenCalledWith("component-unmount");
    expect(instances).toHaveLength(2);
    expect(other.session?.sfu).toBe(instances[1]);
    expect(instances[1]?.connect).toHaveBeenCalledWith(
      "Ada",
      undefined,
      "user-2",
      "ada",
      null,
      undefined,
      expect.objectContaining({ standby: true }),
    );
    first.release();
    other.release();
  });

  it("never lets another account claim a warm session", async () => {
    const held = holdVoiceStandby(profile);
    await flush();

    expect(claimVoiceStandby("channel", "server", "user-2", true)).toBeNull();
    expect(silenceResume).not.toHaveBeenCalled();
    // Still the warming account's to claim.
    expect(claimVoiceStandby("channel", "server", "user-1", true)?.sfu).toBe(
      instances[0],
    );
    held.release();
  });

  it("drops a standby on sign-out even after the session listeners were reset", async () => {
    holdVoiceStandby(profile).release();
    // What the app-session test reset does: every subscriber is forgotten.
    appSession.listeners.clear();
    const held = holdVoiceStandby(profile);
    await flush();

    setAppSessionState("signed-out");

    expect(instances[1]?.disconnect).toHaveBeenCalledWith("component-unmount");
    expect(isStandbyWarm("channel", "server")).toBe(false);
    held.release();
  });

  it("drops unclaimed sessions the moment the app session stops being active", async () => {
    const held = holdVoiceStandby(profile);
    await flush();
    const claimedProfile = { ...profile, channelId: "joined" };
    holdVoiceStandby(claimedProfile);
    await flush();
    claimVoiceStandby("joined", "server", "user-1", true);

    setAppSessionState("unverified");

    expect(instances[0]?.disconnect).toHaveBeenCalledWith("component-unmount");
    expect(isStandbyWarm("channel", "server")).toBe(false);
    // A join in progress is not standby's to end.
    expect(instances[1]?.disconnect).not.toHaveBeenCalled();
    // And nothing warms again while the session is unverified.
    expect(holdVoiceStandby(profile).session).toBeNull();
    expect(instances).toHaveLength(2);
    held.release();
  });

  describe("page activity", () => {
    const member = { user_id: "other", connected: true };
    const input = {
      serverId: "server",
      joinedChannelId: null as string | null,
      activeChannelId: "a",
      channels: [{ id: "a", server_id: "server", channel_type: "voice" }],
      voiceChannelStates: { a: [member] },
      user: { id: "user-1", username: "ada" },
    };
    let visibility: DocumentVisibilityState = "visible";
    let online = true;

    beforeEach(() => {
      visibility = "visible";
      online = true;
      vi.spyOn(document, "visibilityState", "get").mockImplementation(
        () => visibility,
      );
      vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const setVisibility = (next: DocumentVisibilityState) => {
      visibility = next;
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    };
    const advance = async (ms: number) => {
      await act(async () => {
        vi.advanceTimersByTime(ms);
        await flush();
      });
    };
    const touch = async () => {
      await act(async () => {
        window.dispatchEvent(new Event("pointerdown"));
        await flush();
      });
    };

    it("drops standby once the tab stays hidden past the grace and waits for a touch to rewarm", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        noteStandbyInteraction();
        const hook = renderHook(() => useOccupiedVoiceStandby(input));
        await act(async () => flush());
        expect(instances).toHaveLength(1);

        setVisibility("hidden");
        await advance(STANDBY_HIDDEN_GRACE_MS - 1);
        expect(instances[0]?.disconnect).not.toHaveBeenCalled();
        await advance(1);
        expect(instances[0]?.disconnect).toHaveBeenCalledWith(
          "component-unmount",
        );

        setVisibility("visible");
        await advance(STANDBY_REOPEN_COOLDOWN_MS);
        expect(instances).toHaveLength(1);

        await touch();
        expect(instances).toHaveLength(2);
        hook.unmount();
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps the session through an alt-tab shorter than the grace", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        noteStandbyInteraction();
        const hook = renderHook(() => useOccupiedVoiceStandby(input));
        await act(async () => flush());
        expect(instances).toHaveLength(1);

        for (let round = 0; round < 3; round += 1) {
          setVisibility("hidden");
          await advance(STANDBY_HIDDEN_GRACE_MS - 1_000);
          setVisibility("visible");
          await advance(1_000);
        }

        expect(instances).toHaveLength(1);
        expect(instances[0]?.disconnect).not.toHaveBeenCalled();
        hook.unmount();
      } finally {
        vi.useRealTimers();
      }
    });

    it("rebuilds at most once per cooldown when the tab is toggled rapidly", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        noteStandbyInteraction();
        const hook = renderHook(() => useOccupiedVoiceStandby(input));
        await act(async () => flush());
        expect(instances).toHaveLength(1);

        // Hidden past the grace: dropped. Straight back and touched.
        setVisibility("hidden");
        await advance(STANDBY_HIDDEN_GRACE_MS);
        expect(instances[0]?.disconnect).toHaveBeenCalled();
        setVisibility("visible");
        await touch();
        // Offline and back, touched again, all within the cooldown.
        online = false;
        act(() => {
          window.dispatchEvent(new Event("offline"));
        });
        online = true;
        act(() => {
          window.dispatchEvent(new Event("online"));
        });
        await touch();
        await advance(STANDBY_REOPEN_COOLDOWN_MS - 1);
        expect(instances).toHaveLength(1);

        await advance(1);
        expect(instances).toHaveLength(2);

        // Dropped again at once (offline), back online and touched: the
        // next rebuild still waits a full cooldown.
        online = false;
        act(() => {
          window.dispatchEvent(new Event("offline"));
        });
        expect(instances[1]?.disconnect).toHaveBeenCalled();
        online = true;
        act(() => {
          window.dispatchEvent(new Event("online"));
        });
        await touch();
        await advance(STANDBY_REOPEN_COOLDOWN_MS - 1);
        expect(instances).toHaveLength(2);
        await advance(1);
        expect(instances).toHaveLength(3);
        hook.unmount();
      } finally {
        vi.useRealTimers();
      }
    });

    it("drops standby after a minute without use and rewarms on the next touch", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        noteStandbyInteraction();
        const hook = renderHook(() => useOccupiedVoiceStandby(input));
        await act(async () => flush());
        expect(instances).toHaveLength(1);

        act(() => {
          vi.advanceTimersByTime(STANDBY_INTERACTION_WINDOW_MS - 1);
        });
        expect(instances[0]?.disconnect).not.toHaveBeenCalled();
        act(() => {
          vi.advanceTimersByTime(1);
        });
        expect(instances[0]?.disconnect).toHaveBeenCalledWith(
          "component-unmount",
        );

        await act(async () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
          await flush();
        });
        // The touch reopens the gate once the cooldown since the drop ends.
        expect(instances).toHaveLength(1);
        await act(async () => {
          vi.advanceTimersByTime(STANDBY_REOPEN_COOLDOWN_MS);
          await flush();
        });
        expect(instances).toHaveLength(2);
        expect(instances[1]?.disconnect).not.toHaveBeenCalled();
        hook.unmount();
      } finally {
        vi.useRealTimers();
      }
    });

    it("drops standby as soon as the browser goes offline", async () => {
      const hook = renderHook(() => useOccupiedVoiceStandby(input));
      await act(async () => flush());
      expect(instances).toHaveLength(1);

      online = false;
      act(() => {
        window.dispatchEvent(new Event("offline"));
      });
      expect(instances[0]?.disconnect).toHaveBeenCalledWith(
        "component-unmount",
      );
      hook.unmount();
    });
  });
});
