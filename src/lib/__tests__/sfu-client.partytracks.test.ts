import { type TrackInfo, type VoiceState } from "@/lib/types";
import { GatewayOp } from "@/lib/gateway-protocol";
import * as latency from "@/lib/voice/latency-marks";
import type { PartyTracksClientTransport } from "@/lib/sfu-client";
import type { PartyTracksPullError } from "@ralph/voice-media";
import type { RalphPublishedTrack } from "@ralph/voice-media";
import { SessionRecovery } from "@ralph/voice-media";
import { Observable, Subject } from "rxjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SFUClient, type SFUClientOptions } from "../sfu-client";
import {
  MockRTCPeerConnection,
  MockMediaStream,
  MockMediaStreamTrack,
  setupWebRTCMocks,
} from "./webrtc-mocks";

setupWebRTCMocks();

const firstRtp = vi.hoisted(() => ({
  stop: vi.fn(),
  start: vi.fn(),
}));
const joinSampling = vi.hoisted(() => ({
  sampled: vi.fn(() => true),
}));
vi.mock("@/lib/voice/join-latency-sampling", () => ({
  shouldSampleJoinLatency: () => joinSampling.sampled(),
}));
vi.mock("@/lib/voice/first-rtp-probe", () => ({
  startFirstRtpProbe: (...args: unknown[]) => {
    firstRtp.start(...args);
    return firstRtp.stop;
  },
}));

const FORBIDDEN_BROWSER_NATIVE_SIGNALING_OPCODES = new Set<number>([
  GatewayOp.SelectProtocol,
  GatewayOp.TracksReady,
]);

const FIRST_ICE_SERVERS = [{ urls: ["stun:first.example.test"] }];
const SECOND_ICE_SERVERS = [{ urls: ["stun:second.example.test"] }];

function voiceParticipant(
  id: string,
  overrides: Partial<VoiceState> = {},
): VoiceState {
  return {
    id,
    name: id,
    self_mute: false,
    self_deaf: false,
    self_stream: false,
    self_video: false,
    suppress: false,
    tracks: [],
    ...overrides,
  };
}

function emitMediaReady(
  client: SFUClient,
  participantId = "local-participant",
  voiceToken = "voice-token",
  iceServers = FIRST_ICE_SERVERS,
): void {
  client.roomGW.emit("media-ready", {
    participantId,
    voiceToken,
    iceServers,
  });
}

function emitMediaBootstrap(
  client: SFUClient,
  participantId: string,
  voiceToken: string,
): void {
  client.roomGW.emit("media-bootstrap", { participantId, voiceToken });
}

function announcedSfuTracks(send: {
  mock: { calls: Array<[{ op: number; d?: unknown }, ...unknown[]]> };
}): string[] {
  return send.mock.calls
    .map(([message]) => message)
    .filter((message) => message.op === GatewayOp.Video)
    .flatMap(
      (message) =>
        (message.d as { tracks?: TrackInfo[] } | undefined)?.tracks ?? [],
    )
    .map((track) => track.sfu_track_name ?? "");
}

class TestPartyTracksTransport implements PartyTracksClientTransport {
  readonly peerConnection$ = new Subject<RTCPeerConnection>();
  readonly peerConnectionState$ = new Subject<RTCPeerConnectionState>();
  readonly operationOrder: string[] = [];
  readonly sourceTracks = new Map<string, MediaStreamTrack[]>();
  readonly publicationMetadata = new Map<string, Subject<TrackInfo>>();
  readonly pullMetadata = new Map<string, TrackInfo[]>();
  readonly remoteTracks = new Map<string, Subject<MediaStreamTrack>>();
  readonly pullErrors$ = new Subject<PartyTracksPullError>();
  readonly updateVoiceToken = vi.fn();
  readonly updateIceServers = vi.fn();
  readonly dispose = vi.fn();

  readonly push = vi.fn(
    (
      sourceTrack$: Observable<MediaStreamTrack>,
      identity: RalphPublishedTrack,
    ): Observable<TrackInfo> => {
      this.operationOrder.push(`push:${identity.trackName}`);
      const tracks: MediaStreamTrack[] = [];
      sourceTrack$.subscribe((track) => tracks.push(track));
      this.sourceTracks.set(identity.trackName, tracks);
      const metadata = new Subject<TrackInfo>();
      this.publicationMetadata.set(identity.trackName, metadata);
      return metadata;
    },
  );

  pull(track$: Observable<TrackInfo>): Observable<MediaStreamTrack> {
    let trackName = "";
    const metadata: TrackInfo[] = [];
    track$.subscribe((track) => {
      trackName = track.track_name;
      metadata.push(track);
    });
    this.operationOrder.push(`pull:${trackName}`);
    this.pullMetadata.set(trackName, metadata);
    const remoteTrack = new Subject<MediaStreamTrack>();
    this.remoteTracks.set(trackName, remoteTrack);
    return remoteTrack;
  }
}

describe("SFUClient PartyTracks facade", () => {
  afterEach(() => {
    joinSampling.sampled.mockReset();
    joinSampling.sampled.mockReturnValue(true);
  });

  it("releases an early pending publication as soon as media bootstrap arrives", async () => {
    const transport = new TestPartyTracksTransport();
    const createPartyTracksTransport = vi.fn(() => transport);
    const client = new SFUClient("test-room", { createPartyTracksTransport });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    client.connect("Local participant");
    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const publication = client.publishTracks(
      new MockMediaStream([microphone]) as unknown as MediaStream,
      "cam",
    );
    void publication.catch(() => {});

    expect(createPartyTracksTransport).not.toHaveBeenCalled();
    emitMediaBootstrap(client, "reserved-participant", "bootstrap-token");
    await Promise.resolve();
    expect(createPartyTracksTransport).toHaveBeenCalledOnce();
    await publication;

    expect(transport.push).toHaveBeenCalledOnce();
    client.disconnect("component-unmount");
  });

  it("starts PartyTracks with bootstrap ICE servers", async () => {
    const transport = new TestPartyTracksTransport();
    const createPartyTracksTransport = vi.fn(() => transport);
    const client = new SFUClient("test-room", { createPartyTracksTransport });

    client.roomGW.emit("media-bootstrap", {
      participantId: "reserved-participant",
      voiceToken: "bootstrap-token",
      iceServers: FIRST_ICE_SERVERS,
    });
    await Promise.resolve();

    expect(createPartyTracksTransport).toHaveBeenCalledWith(
      {
        roomSlug: "test-room",
        participantId: "reserved-participant",
        voiceToken: "bootstrap-token",
        iceServers: FIRST_ICE_SERVERS,
      },
      expect.any(SessionRecovery),
    );
    client.disconnect("component-unmount");
  });

  async function publishingClient(
    createPartyTracksTransport: NonNullable<
      SFUClientOptions["createPartyTracksTransport"]
    >,
  ) {
    const client = new SFUClient("test-room", { createPartyTracksTransport });
    const states: string[] = [];
    const stages: string[] = [];
    client.on("connection-state", ({ state }) => states.push(state));
    client.on("audio-recovery", ({ stage }) => stages.push(stage));
    emitMediaBootstrap(client, "local-participant", "voice-token");
    await Promise.resolve();
    const publish = () =>
      client.publishTracks(
        new MockMediaStream([
          new MockMediaStreamTrack("audio") as unknown as MediaStreamTrack,
        ]) as unknown as MediaStream,
        "cam",
      );
    return { client, states, stages, publish };
  }

  it("an idle listener needs a session but no media exchange to be ready", async () => {
    vi.useFakeTimers();
    let recovery!: SessionRecovery;
    const { client, stages, states } = await publishingClient(
      (_credentials, firstExchange) => {
        recovery = firstExchange!;
        return new TestPartyTracksTransport();
      },
    );
    recovery.sessionLimitMs();
    await vi.advanceTimersByTimeAsync(70_000);
    const peer = new EventTarget() as RTCPeerConnection;
    recovery.watch(peer, () => {});
    expect(stages).toEqual(["still-trying", "recovered"]);
    expect(states.at(-1)).toBe("connected");
    expect(client.getJoinedConnectionState()).toBe("connected");
    client.disconnect("component-unmount");
    vi.useRealTimers();
  });

  it("shows a join as connecting only while its audio has yet to connect", async () => {
    const cold = await publishingClient(() => new TestPartyTracksTransport());
    expect(cold.client.getJoinedConnectionState()).toBe("connected");
    await cold.publish();
    expect(cold.states).toEqual(["connecting"]);
    expect(cold.client.getJoinedConnectionState()).toBe("connecting");

    // A prepared session: connected before the join, so nothing waits.
    const transport = new TestPartyTracksTransport();
    const prepared = await publishingClient(() => transport);
    transport.peerConnectionState$.next("connected");
    await prepared.publish();
    expect(prepared.states).toEqual(["connected"]);
    expect(prepared.client.getJoinedConnectionState()).toBe("connected");

    cold.client.disconnect("component-unmount");
    prepared.client.disconnect("component-unmount");
  });

  it.each([
    ["failed", "failed"],
    ["disconnected", "disconnected"],
    ["closed", "disconnected"],
  ] as const)(
    "does not show a join as connected over a %s media connection",
    async (state, shown) => {
      const transport = new TestPartyTracksTransport();
      const { client, publish } = await publishingClient(() => transport);
      transport.peerConnectionState$.next("connected");
      await publish();
      transport.peerConnectionState$.next(state);
      expect(client.getJoinedConnectionState()).toBe(shown);

      client.disconnect("component-unmount");
    },
  );

  /** A client publishing audio, with its media sessions driven by hand. */
  async function failingClient() {
    let recovery!: SessionRecovery;
    const transport = new TestPartyTracksTransport();
    const made = await publishingClient((_credentials, firstExchange) => {
      recovery = firstExchange!;
      return transport;
    });
    await made.publish();
    const sessions: EventTarget[] = [];
    const open = () => {
      const session = Object.assign(new EventTarget(), {
        connectionState: "new",
        close: () => {},
      });
      sessions.push(session);
      recovery.watch(session as unknown as RTCPeerConnection, open);
    };
    open();
    /** One failed offer, and the wait for what follows it. */
    const fail = async (status: number) => {
      const attempt = recovery.begin(
        sessions.at(-1) as unknown as RTCPeerConnection,
        "push",
      );
      attempt?.onStatus(status);
      attempt?.failed();
      await vi.advanceTimersByTimeAsync(20_000);
    };
    return { ...made, transport, sessions, fail };
  }

  it("says so when it gives up, and starts over when the voice socket is back", async () => {
    vi.useFakeTimers();
    const { client, sessions, stages, states, fail } = await failingClient();
    await fail(400);
    await fail(400);

    expect(stages).toEqual(["gave-up"]);
    expect(states.at(-1)).toBe("failed");
    expect(client.getJoinedConnectionState()).toBe("failed");

    client.voiceGW.emit("voice-ready", { tracks: [] });
    expect(sessions).toHaveLength(3);
    expect(stages).toEqual(["gave-up", "restarted"]);
    expect(states.at(-1)).toBe("connecting");

    client.disconnect("component-unmount");
    vi.useRealTimers();
  });

  it("stays failed through the later tries until one connects", async () => {
    vi.useFakeTimers();
    const { client, transport, sessions, stages, states, fail } =
      await failingClient();
    for (let i = 0; i < 6; i++) await fail(503);
    expect(stages).toEqual(["still-trying"]);
    expect(states.at(-1)).toBe("failed");
    const shown = states.length;

    await vi.advanceTimersByTimeAsync(20_000);
    expect(sessions).toHaveLength(7);
    client.voiceGW.emit("voice-ready", { tracks: [] });
    transport.peerConnectionState$.next("new");
    transport.peerConnectionState$.next("connecting");
    expect(states).toHaveLength(shown);
    expect(client.getJoinedConnectionState()).toBe("failed");

    Object.assign(sessions[6], { connectionState: "connected" });
    sessions[6].dispatchEvent(new Event("connectionstatechange"));
    transport.peerConnectionState$.next("connected");

    expect(stages).toEqual(["still-trying", "recovered"]);
    expect(states.at(-1)).toBe("connected");
    expect(client.getJoinedConnectionState()).toBe("connected");

    client.disconnect("component-unmount");
    vi.useRealTimers();
  });

  it("shows a refused token as failed until the session connects", async () => {
    vi.useFakeTimers();
    const { client, transport, sessions, stages, states, fail } =
      await failingClient();
    await fail(401);
    await fail(401);

    expect(states.at(-1)).toBe("failed");
    expect(client.getJoinedConnectionState()).toBe("failed");
    expect(stages).toEqual(["denied"]);
    expect(sessions).toHaveLength(1);

    // The token is good again and the same session connects.
    Object.assign(sessions[0], { connectionState: "connected" });
    sessions[0].dispatchEvent(new Event("connectionstatechange"));
    transport.peerConnectionState$.next("connected");
    expect(stages).toEqual(["denied", "recovered"]);
    expect(states.at(-1)).toBe("connected");

    client.disconnect("component-unmount");
    vi.useRealTimers();
  });

  it("starts over after a refused token when the voice socket is back", async () => {
    vi.useFakeTimers();
    const { client, sessions, stages, states, fail } = await failingClient();
    await fail(401);
    await fail(401);

    client.voiceGW.emit("voice-ready", { tracks: [] });
    expect(stages).toEqual(["denied", "restarted"]);
    expect(states.at(-1)).toBe("connecting");
    expect(sessions).toHaveLength(1);

    client.disconnect("component-unmount");
    vi.useRealTimers();
  });

  it("keeps a standby voice socket unidentified until promotion", async () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    const promote = vi
      .spyOn(client.roomGW, "promoteStandby")
      .mockImplementation(() => {});
    const identify = vi
      .spyOn(client.voiceGW, "connectVoice")
      .mockImplementation(() => {});
    const send = vi.spyOn(client.voiceGW, "send");
    client.connect("Local", undefined, "user-1", undefined, null, null, {
      standby: true,
      channelId: "channel",
      serverId: "server",
    });
    emitMediaBootstrap(client, "local-participant", "voice-token");
    emitMediaReady(client);
    client.roomGW.emit("ready", {
      participantId: "local-participant",
      sessionId: "local-session",
      iceServers: FIRST_ICE_SERVERS,
      voiceToken: "voice-token",
      tracksToQueue: [],
      participants: [],
    });
    client.roomGW.emit("resumed", { participants: [] });

    // The silent standby publication reaches the SFU...
    const silence = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const published = client.publishTracks(
      new MockMediaStream([silence]) as unknown as MediaStream,
      "cam",
    );
    await published;
    transport.publicationMetadata.get("cam-audio-local-participant")?.next({
      participant_id: "local-participant",
      track_name: "cam-audio-local-participant",
      sfu_track_name: "opaque-local-audio",
      session_id: "local-session",
      kind: "audio",
    });

    // ...but the voice room never hears about this session: no identify, so
    // no track list to pull and nobody is offered the silent track.
    expect(identify).not.toHaveBeenCalled();
    expect(transport.operationOrder.some((op) => op.startsWith("pull:"))).toBe(
      false,
    );
    // Nothing is queued for it either: VoiceReady announces publications.
    expect(client.voiceGW.getDebugState().queued).toBe(0);

    client.promoteStandby({ selfMute: false, selfDeaf: false });
    expect(identify).toHaveBeenCalledOnce();
    expect(promote).toHaveBeenCalledOnce();

    client.voiceGW.emit("voice-ready", {
      tracks: [
        {
          participant_id: "remote-participant",
          track_name: "cam-audio-remote-participant",
          sfu_track_name: "opaque-remote-audio",
          session_id: "remote-session",
          kind: "audio",
        },
      ],
    });
    expect(transport.operationOrder).toContain(
      "pull:cam-audio-remote-participant",
    );
    expect(announcedSfuTracks(send)).toEqual(["opaque-local-audio"]);
    client.disconnect("component-unmount");
  });

  const FIRST_PULL_TRACK = {
    participant_id: "remote-one",
    track_name: "cam-audio-remote-one",
    sfu_track_name: "opaque-one",
    session_id: "session-one",
    kind: "audio" as const,
  };

  it.each([
    "retrying pull",
    "new participant before connection",
    "new participant after connection",
  ])("the first session notice respects a %s", async (which) => {
    vi.useFakeTimers();
    let recovery!: SessionRecovery;
    let transport!: TestPartyTracksTransport;
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: (_credentials, firstExchange) => {
        recovery = firstExchange!;
        transport = new TestPartyTracksTransport();
        return transport;
      },
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const stages: string[] = [];
    client.on("audio-recovery", ({ stage }) => stages.push(stage));
    try {
      emitMediaReady(client);
      // The shared mock connects as soon as its listener is installed.
      const peer = Object.assign(new EventTarget(), {
        connectionState: "new",
      }) as RTCPeerConnection;
      if (which !== "retrying pull") {
        vi.spyOn(client.statsHub, "start").mockImplementation(() => {});
        recovery.watch(peer, () => {});
        transport.peerConnection$.next(peer);
        const connected = which === "new participant after connection";
        if (connected) {
          Object.assign(peer, { connectionState: "connected" });
          peer.dispatchEvent(new Event("connectionstatechange"));
          transport.peerConnectionState$.next("connected");
        }
        const first = recovery;
        emitMediaReady(client, "replacement", "new-token");
        expect(recovery).not.toBe(first);
        recovery.sessionLimitMs();
        await vi.advanceTimersByTimeAsync(71_000);
        expect(stages).toEqual(connected ? [] : ["still-trying"]);
      } else {
        recovery.sessionLimitMs();
        client.voiceGW.emit("voice-ready", { tracks: [FIRST_PULL_TRACK] });
        await vi.advanceTimersByTimeAsync(71_000);
        // The last unanswered pull ended at 65 s. The next starts at 81 s.
        expect(transport.operationOrder).toContain("pull:cam-audio-remote-one");
        recovery.watch(peer, () => {});
        expect(stages).toEqual(["still-trying"]);
        await vi.advanceTimersByTimeAsync(11_000);
        Object.assign(peer, { connectionState: "connected" });
        peer.dispatchEvent(new Event("connectionstatechange"));
        expect(stages).toEqual(["still-trying", "recovered"]);
      }
    } finally {
      client.disconnect("component-unmount");
      vi.useRealTimers();
    }
  });

  function connectedClientAwaitingFirstPull() {
    firstRtp.start.mockClear();
    firstRtp.stop.mockClear();
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    client.connect("Local", undefined, "user-1", undefined, null, null, {
      channelId: "channel",
      serverId: "server",
    });
    emitMediaBootstrap(client, "local-participant", "voice-token");
    emitMediaReady(client);
    return client;
  }

  it("starts the first-audio poll for a sampled join", () => {
    joinSampling.sampled.mockReturnValue(true);
    const client = connectedClientAwaitingFirstPull();
    client.voiceGW.emit("voice-ready", { tracks: [FIRST_PULL_TRACK] });
    expect(firstRtp.start).toHaveBeenCalledTimes(1);
    client.disconnect("component-unmount");
  });

  it("never starts the first-audio poll for an unsampled join", () => {
    joinSampling.sampled.mockReturnValue(false);
    const client = connectedClientAwaitingFirstPull();
    client.voiceGW.emit("voice-ready", { tracks: [FIRST_PULL_TRACK] });
    expect(firstRtp.start).not.toHaveBeenCalled();
    client.disconnect("component-unmount");
  });

  it("polls for the first audio bytes only from a join's first pull, until teardown", async () => {
    joinSampling.sampled.mockReturnValue(true);
    firstRtp.start.mockClear();
    firstRtp.stop.mockClear();
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    client.connect("Local", undefined, "user-1", undefined, null, null, {
      channelId: "channel",
      serverId: "server",
    });
    emitMediaBootstrap(client, "local-participant", "voice-token");
    emitMediaReady(client);
    // No pull yet: no poll, so nothing runs between joins.
    expect(firstRtp.start).not.toHaveBeenCalled();

    const remote = (name: string) => ({
      participant_id: `remote-${name}`,
      track_name: `cam-audio-remote-${name}`,
      sfu_track_name: `opaque-${name}`,
      session_id: `session-${name}`,
      kind: "audio" as const,
    });
    client.voiceGW.emit("voice-ready", { tracks: [remote("one")] });
    expect(firstRtp.start).toHaveBeenCalledTimes(1);

    // A later participant's pull is not the join's first audio.
    client.voiceGW.emit("voice-ready", {
      tracks: [remote("one"), remote("two")],
    });
    expect(firstRtp.start).toHaveBeenCalledTimes(1);

    client.disconnect("component-unmount");
    expect(firstRtp.stop).toHaveBeenCalled();
  });

  it("promotes once for an early promote and hands the view what it held, in order", () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    const promote = vi
      .spyOn(client.roomGW, "promoteStandby")
      .mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    client.connect("Local", undefined, "user-1", undefined, null, null, {
      standby: true,
      channelId: "channel",
      serverId: "server",
    });
    emitMediaBootstrap(client, "local-participant", "voice-token");
    emitMediaReady(client);
    client.roomGW.emit("ready", {
      participantId: "local-participant",
      sessionId: "local-session",
      iceServers: FIRST_ICE_SERVERS,
      voiceToken: "voice-token",
      tracksToQueue: [],
      participants: [],
    });

    expect(client.canPromoteEarly()).toBe(true);
    expect(
      client.promoteStandbyEarly({ selfMute: true, selfDeaf: false }),
    ).toBe(true);
    expect(promote).toHaveBeenCalledOnce();
    expect(promote).toHaveBeenCalledWith({ selfMute: true, selfDeaf: false });
    expect(client.canPromoteEarly()).toBe(false);

    // Events the promotion brings before any view listens are held, not lost.
    client.roomGW.emit("resumed", { participants: [] });
    const seen: string[] = [];
    client.on("joined", () => seen.push("joined"));
    client.on("participants-sync", () => seen.push("participants-sync"));
    expect(seen).toEqual([]);

    // The view's own promote does not go out again; it adopts the early one.
    client.promoteStandby({ selfMute: true, selfDeaf: false });
    expect(promote).toHaveBeenCalledOnce();
    client.adoptEarlyPromotion();
    expect(seen).toEqual(["joined", "participants-sync"]);
    expect(promote).toHaveBeenCalledOnce();

    // Events after adoption are live again.
    client.roomGW.emit("resumed", { participants: [] });
    expect(seen).toEqual(["joined", "participants-sync", "participants-sync"]);
    client.disconnect("component-unmount");
  });

  it("refuses a stray second early promote and holds nothing for it", () => {
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => new TestPartyTracksTransport(),
    });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    const promote = vi
      .spyOn(client.roomGW, "promoteStandby")
      .mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    client.connect("Local", undefined, "user-1", undefined, null, null, {
      standby: true,
      channelId: "channel",
      serverId: "server",
    });
    expect(client.promoteStandbyEarly()).toBe(true);
    client.adoptEarlyPromotion();

    expect(client.promoteStandbyEarly()).toBe(false);
    expect(promote).toHaveBeenCalledOnce();
    // Nothing is held: an event reaches a listener at once.
    const seen: string[] = [];
    client.on("participants-sync", () => seen.push("participants-sync"));
    client.roomGW.emit("resumed", { participants: [] });
    expect(seen).toEqual(["participants-sync"]);
    client.disconnect("component-unmount");
  });

  it("does not promote early a client that is not a standby", () => {
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => new TestPartyTracksTransport(),
    });
    expect(client.canPromoteEarly()).toBe(false);
    expect(client.promoteStandbyEarly()).toBe(false);
    client.disconnect("component-unmount");
  });

  it("announces only the republished track when an idle standby is claimed", async () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    vi.spyOn(client.roomGW, "promoteStandby").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const send = vi.spyOn(client.voiceGW, "send");
    client.connect("Local", undefined, "user-1", undefined, null, null, {
      standby: true,
      channelId: "channel",
      serverId: "server",
    });
    emitMediaBootstrap(client, "local-participant", "voice-token");
    emitMediaReady(client);
    const silence = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    await client.publishTracks(
      new MockMediaStream([silence]) as unknown as MediaStream,
      "cam",
    );
    const trackName = "cam-audio-local-participant";
    const answer = (sfuTrackName: string) =>
      transport.publicationMetadata.get(trackName)?.next({
        participant_id: "local-participant",
        track_name: trackName,
        sfu_track_name: sfuTrackName,
        session_id: "local-session",
        kind: "audio",
      });
    answer("garbage-collected-by-sfu");

    // The claim found the silence idle past the SFU's limit.
    expect(client.republishTrack(trackName)).toBe(true);
    expect(transport.push).toHaveBeenCalledTimes(2);
    expect(client.getPublishedTrack(trackName)).toBe(silence);
    client.promoteStandby({ selfMute: false, selfDeaf: false });
    client.voiceGW.emit("voice-ready", { tracks: [] });
    // Not yet answered: nothing to announce, and never the dead track.
    expect(announcedSfuTracks(send)).toEqual([]);

    answer("fresh-track");
    expect(announcedSfuTracks(send)).toEqual(["fresh-track"]);
    expect(client.republishTrack("cam-audio-nobody")).toBe(false);
    client.disconnect("component-unmount");
  });

  it("identifies on the voice socket from the ticket bootstrap, before MediaReady", () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    const identify = vi
      .spyOn(client.voiceGW, "connectVoice")
      .mockImplementation(() => {});
    client.connect("Local", undefined, "user-1", undefined, null, null, {
      channelId: "channel",
      serverId: "server",
    });

    emitMediaBootstrap(client, "local-participant", "bootstrap-token");

    expect(identify).toHaveBeenCalledOnce();
    expect(identify.mock.calls[0]?.slice(0, 2)).toEqual([
      "local-participant",
      "bootstrap-token",
    ]);
    client.disconnect("component-unmount");
  });

  it("drops standby tracks that stop or leave before promotion", () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    vi.spyOn(client.roomGW, "promoteStandby").mockImplementation(() => {});
    client.connect("Local", undefined, "user-1", undefined, null, null, {
      standby: true,
    });
    emitMediaReady(client);
    const stopped = {
      participant_id: "remote-participant",
      track_name: "cam-audio-remote-participant",
      sfu_track_name: "opaque-remote-audio",
      session_id: "remote-session",
      kind: "audio" as const,
    };
    const left = {
      participant_id: "left-participant",
      track_name: "cam-audio-left-participant",
      sfu_track_name: "opaque-left-audio",
      session_id: "left-session",
      kind: "audio" as const,
    };
    client.voiceGW.emit("voice-ready", { tracks: [stopped, left] });
    client.voiceGW.emit("stop-tracks", {
      track_names: [stopped.track_name],
      tracks: [stopped],
    });
    client.voiceGW.emit("client-disconnect", {
      participant_id: "left-participant",
    });
    expect(transport.operationOrder).toEqual([
      "pull:cam-audio-remote-participant",
      "pull:cam-audio-left-participant",
    ]);
    client.promoteStandby();
    expect(transport.operationOrder).toEqual([
      "pull:cam-audio-remote-participant",
      "pull:cam-audio-left-participant",
    ]);
    client.disconnect("component-unmount");
  });

  it("keeps the standby roster current until promotion replays it", () => {
    const client = new SFUClient("test-room");
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    client.connect("Local", undefined, "user-1", undefined, null, null, {
      standby: true,
    });
    const seated = voiceParticipant("seated", { self_video: true });
    const joined: VoiceState[][] = [];
    client.on("joined", (event) => {
      joined.push(
        event.participants.map((participant) => ({ ...participant })),
      );
    });
    client.roomGW.emit("ready", {
      participantId: "local-participant",
      sessionId: "local-session",
      iceServers: FIRST_ICE_SERVERS,
      voiceToken: "ready-token",
      tracksToQueue: [],
      participants: [seated, voiceParticipant("leaver")],
    });

    client.roomGW.emit("participant-joined", {
      participant: voiceParticipant("newcomer", { user_id: "user-new" }),
    });
    client.roomGW.emit("voice-state-update", {
      action: "update",
      participant: {
        id: "seated",
        self_mute: true,
        self_deaf: false,
        self_stream: false,
        self_video: false,
        suppress: false,
        tracks: [],
      },
    });
    client.roomGW.emit("participant-left", { participantId: "leaver" });

    expect(client.replayJoinedSnapshot()).toBe(true);
    expect(joined[1]?.map((participant) => participant.id)).toEqual([
      "seated",
      "newcomer",
    ]);
    expect(joined[1]?.[0]).toMatchObject({
      name: "seated",
      self_mute: true,
      self_video: false,
    });
    expect(joined[1]?.[1]?.user_id).toBe("user-new");
    client.disconnect("component-unmount");
  });

  it("enriches same-generation bootstrap credentials without recreating media", async () => {
    const transport = new TestPartyTracksTransport();
    const createPartyTracksTransport = vi.fn(() => transport);
    const client = new SFUClient("test-room", { createPartyTracksTransport });

    emitMediaBootstrap(client, "reserved-participant", "bootstrap-token");
    await Promise.resolve();
    expect(createPartyTracksTransport).toHaveBeenCalledOnce();
    client.roomGW.emit("ready", {
      participantId: "reserved-participant",
      sessionId: "reserved-participant",
      iceServers: FIRST_ICE_SERVERS,
      voiceToken: "ready-token",
      tracksToQueue: [],
      participants: [],
    });

    expect(createPartyTracksTransport).toHaveBeenCalledOnce();
    expect(transport.updateVoiceToken).toHaveBeenCalledWith("ready-token");
    expect(transport.updateIceServers).toHaveBeenCalledWith(FIRST_ICE_SERVERS);
    client.disconnect("component-unmount");
  });

  it("queues early publication metadata through VoiceGW exactly once", async () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    const send = vi.spyOn(client.voiceGW, "send");
    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const publication = client.publishTracks(
      new MockMediaStream([microphone]) as unknown as MediaStream,
      "cam",
    );
    void publication.catch(() => {});

    emitMediaBootstrap(client, "reserved-participant", "bootstrap-token");
    await Promise.resolve();
    expect(transport.push).toHaveBeenCalledOnce();
    await publication;
    transport.publicationMetadata.get("cam-audio-reserved-participant")!.next({
      participant_id: "reserved-participant",
      track_name: "cam-audio-reserved-participant",
      sfu_track_name: "party-track",
      session_id: "party-session",
      kind: "audio",
    });
    client.roomGW.emit("ready", {
      participantId: "reserved-participant",
      sessionId: "reserved-participant",
      iceServers: FIRST_ICE_SERVERS,
      voiceToken: "ready-token",
      tracksToQueue: [],
      participants: [],
    });

    expect(
      send.mock.calls.filter(([message]) => message.op === GatewayOp.Video),
    ).toHaveLength(1);
    client.disconnect("component-unmount");
  });

  it("replaces stale bootstrap media once and disposes it on abort", async () => {
    const transports: TestPartyTracksTransport[] = [];
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => {
        const transport = new TestPartyTracksTransport();
        transports.push(transport);
        return transport;
      }),
    });

    emitMediaBootstrap(client, "participant-a", "token-a");
    emitMediaBootstrap(client, "participant-b", "token-b");
    await Promise.resolve();

    expect(transports).toHaveLength(2);
    expect(transports[0]?.dispose).toHaveBeenCalledOnce();
    expect(transports[1]?.dispose).not.toHaveBeenCalled();
    client.disconnect("component-unmount");
    expect(transports[1]?.dispose).toHaveBeenCalledOnce();
  });

  it("rejects an early publication when bootstrap is aborted", async () => {
    const client = new SFUClient("test-room");
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    client.connect("Local participant");
    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const publication = client.publishTracks(
      new MockMediaStream([microphone]) as unknown as MediaStream,
      "cam",
    );
    void publication.catch(() => {});

    client.disconnect("component-unmount");

    await expect(publication).rejects.toThrow("SFU client disconnected");
  });

  it("preserves the existing MediaReady path when bootstrap is absent", async () => {
    const transport = new TestPartyTracksTransport();
    const createPartyTracksTransport = vi.fn(() => transport);
    const client = new SFUClient("test-room", { createPartyTracksTransport });

    emitMediaReady(client);
    await Promise.resolve();

    expect(createPartyTracksTransport).toHaveBeenCalledOnce();
    client.disconnect("component-unmount");
  });

  it("keeps an established resume identity until fallback admission or a new join", () => {
    const transports: TestPartyTracksTransport[] = [];
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => {
        const transport = new TestPartyTracksTransport();
        transports.push(transport);
        return transport;
      }),
    });

    client.roomGW.emit("ready", {
      participantId: "established",
      sessionId: "established",
      iceServers: FIRST_ICE_SERVERS,
      voiceToken: "established-token",
      tracksToQueue: [],
      participants: [],
    });
    emitMediaBootstrap(client, "speculative-reconnect", "speculative-token");
    expect(transports).toHaveLength(1);
    expect(client.getParticipantId()).toBe("established");

    client.roomGW.emit("media-ready", {
      participantId: "fallback-admission",
      iceServers: SECOND_ICE_SERVERS,
      voiceToken: "fallback-token",
    });
    expect(transports).toHaveLength(2);
    expect(transports[0]?.dispose).toHaveBeenCalledOnce();
    expect(client.getParticipantId()).toBe("fallback-admission");

    client.disconnect("component-unmount");
    client.connect("New join");
    emitMediaBootstrap(client, "new-join", "new-join-token");
    expect(transports).toHaveLength(3);
    expect(client.getParticipantId()).toBe("new-join");
    client.disconnect("component-unmount");
  });
  it("starts RoomGW and VoiceGW preparation in the same connect turn", () => {
    const client = new SFUClient("test-room");
    const calls: string[] = [];
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {
      calls.push("room");
    });
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {
      calls.push("voice");
    });

    client.connect("Local participant");

    expect(calls).toEqual(["room", "voice"]);
    client.disconnect("component-unmount");
  });

  it("refreshes credentials before expiry and updates the existing PartyTracks session", () => {
    vi.useFakeTimers();
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.roomGW, "isReady", "get").mockReturnValue(true);
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const requestCredentialRefresh = vi
      .spyOn(client.roomGW, "requestCredentialRefresh")
      .mockImplementation(() => {});
    const updateVoiceToken = vi.spyOn(client.voiceGW, "updateVoiceToken");
    const send = vi.spyOn(client.voiceGW, "send");

    try {
      client.roomGW.emit("ready", {
        participantId: "local-participant",
        sessionId: "local-participant",
        iceServers: FIRST_ICE_SERVERS,
        voiceToken: "voice-token-1",
        tracksToQueue: [],
        participants: [],
      });

      vi.advanceTimersByTime(45 * 60 * 1000 - 1);
      expect(requestCredentialRefresh).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(requestCredentialRefresh).toHaveBeenCalledOnce();

      client.roomGW.emit("resumed", {
        voiceToken: "voice-token-2",
        iceServers: SECOND_ICE_SERVERS,
        participants: [],
      });

      expect(updateVoiceToken).toHaveBeenCalledWith("voice-token-2");
      expect(transport.updateVoiceToken).toHaveBeenCalledWith("voice-token-2");
      expect(transport.updateIceServers).toHaveBeenCalledWith(
        SECOND_ICE_SERVERS,
      );
      expect(
        send.mock.calls.some(([message]) =>
          FORBIDDEN_BROWSER_NATIVE_SIGNALING_OPCODES.has(message.op),
        ),
      ).toBe(false);
    } finally {
      client.disconnect("component-unmount");
      vi.useRealTimers();
    }
  });

  it("keeps the admission's credentials when Ready carries none", () => {
    vi.useFakeTimers();
    const transport = new TestPartyTracksTransport();
    const createPartyTracksTransport = vi.fn(() => transport);
    const client = new SFUClient("test-room", { createPartyTracksTransport });
    vi.spyOn(client.roomGW, "isReady", "get").mockReturnValue(true);
    const connectVoice = vi
      .spyOn(client.voiceGW, "connectVoice")
      .mockImplementation(() => {});
    const requestCredentialRefresh = vi
      .spyOn(client.roomGW, "requestCredentialRefresh")
      .mockImplementation(() => {});
    const joined = vi.fn();
    client.on("joined", joined);

    try {
      client.roomGW.emit("media-bootstrap", {
        participantId: "local-participant",
        voiceToken: "admission-token",
        iceServers: FIRST_ICE_SERVERS,
      });
      client.roomGW.emit("ready", {
        participantId: "local-participant",
        sessionId: "local-participant",
        tracksToQueue: [],
        participants: [],
      });

      // One PartyTracks session, on the admission's token and TURN.
      expect(createPartyTracksTransport).toHaveBeenCalledOnce();
      expect(transport.updateVoiceToken).toHaveBeenCalledWith(
        "admission-token",
      );
      expect(connectVoice).toHaveBeenLastCalledWith(
        "local-participant",
        "admission-token",
        "test-room",
        expect.any(Function),
        expect.any(Object),
      );
      expect(joined).toHaveBeenCalledWith(
        expect.objectContaining({ iceServers: FIRST_ICE_SERVERS }),
      );
      expect(requestCredentialRefresh).not.toHaveBeenCalled();

      // Refreshed 45 minutes after the admission's token arrived.
      vi.advanceTimersByTime(45 * 60 * 1000);
      expect(requestCredentialRefresh).toHaveBeenCalledOnce();
    } finally {
      client.disconnect("component-unmount");
      vi.useRealTimers();
    }
  });

  it("refreshes an overdue token once a credential-less Resume lands, without reconnecting", () => {
    vi.useFakeTimers();
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    let roomReady = true;
    vi.spyOn(client.roomGW, "isReady", "get").mockImplementation(
      () => roomReady,
    );
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const forceReconnect = vi
      .spyOn(client.roomGW, "forceReconnect")
      .mockImplementation(() => {});
    const requestCredentialRefresh = vi
      .spyOn(client.roomGW, "requestCredentialRefresh")
      .mockImplementation(() => {});

    try {
      client.roomGW.emit("media-bootstrap", {
        participantId: "local-participant",
        voiceToken: "admission-token",
      });
      client.roomGW.emit("ready", {
        participantId: "local-participant",
        sessionId: "local-participant",
        tracksToQueue: [],
        participants: [],
      });

      // The room socket is reconnecting when the refresh falls due: wait.
      roomReady = false;
      vi.advanceTimersByTime(60 * 60 * 1000);
      expect(requestCredentialRefresh).not.toHaveBeenCalled();
      expect(forceReconnect).not.toHaveBeenCalled();

      // Its Resumed brings no token (the admission's is kept): refresh now.
      roomReady = true;
      client.roomGW.emit("resumed", { participants: [] });
      vi.advanceTimersByTime(0);
      expect(requestCredentialRefresh).toHaveBeenCalledOnce();

      // The op 40 reply resets the clock.
      client.roomGW.emit("resumed", {
        voiceToken: "refreshed-token",
        participants: [],
      });
      vi.advanceTimersByTime(45 * 60 * 1000 - 1);
      expect(requestCredentialRefresh).toHaveBeenCalledOnce();
      expect(forceReconnect).not.toHaveBeenCalled();
    } finally {
      client.disconnect("component-unmount");
      vi.useRealTimers();
    }
  });

  describe("remote reconnect grace", () => {
    const remoteAudio: TrackInfo = {
      participant_id: "remote-participant",
      track_name: "cam-audio-remote-participant",
      sfu_track_name: "opaque-remote-audio",
      session_id: "remote-session",
      kind: "audio",
    };

    function pulledRemoteAudio() {
      const transport = new TestPartyTracksTransport();
      const client = new SFUClient("test-room", {
        createPartyTracksTransport: () => transport,
      });
      vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
      emitMediaReady(client);
      const remoteTracks: Array<{ action?: string; trackName?: string }> = [];
      client.on("remote-track", ({ action, trackInfo }) => {
        remoteTracks.push({ action, trackName: trackInfo.track_name });
      });
      client.voiceGW.emit("voice-ready", { tracks: [remoteAudio] });
      const remote = new MockMediaStreamTrack(
        "audio",
      ) as unknown as MediaStreamTrack;
      transport.remoteTracks.get(remoteAudio.track_name)?.next(remote);
      expect(remoteTracks).toEqual([
        { action: "add", trackName: remoteAudio.track_name },
      ]);
      return { client, transport, remoteTracks };
    }

    it("keeps a remote participant's audio while their voice socket reconnects", () => {
      vi.useFakeTimers();
      try {
        const { client, transport, remoteTracks } = pulledRemoteAudio();
        const onSpeaking = vi.fn();
        client.on("speaking", onSpeaking);

        client.voiceGW.emit("client-disconnect", {
          participant_id: remoteAudio.participant_id,
        });
        // Speaking stops at once; the audio does not.
        expect(onSpeaking).toHaveBeenLastCalledWith({
          participantId: remoteAudio.participant_id,
          speaking: 0,
        });
        vi.advanceTimersByTime(1_000);
        client.voiceGW.emit("track-offered", remoteAudio);
        vi.advanceTimersByTime(5_000);

        expect(remoteTracks).toHaveLength(1);
        // Same publication offered again: the pull just carries on.
        expect(transport.operationOrder).toEqual([
          `pull:${remoteAudio.track_name}`,
        ]);
        client.disconnect("component-unmount");
      } finally {
        vi.useRealTimers();
      }
    });

    it("drops a remote participant who does not come back after the grace", () => {
      vi.useFakeTimers();
      try {
        const { client, remoteTracks } = pulledRemoteAudio();
        client.voiceGW.emit("client-disconnect", {
          participant_id: remoteAudio.participant_id,
        });
        vi.advanceTimersByTime(2_999);
        expect(remoteTracks).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(remoteTracks.at(-1)).toEqual({
          action: "remove",
          trackName: remoteAudio.track_name,
        });
        client.disconnect("component-unmount");
      } finally {
        vi.useRealTimers();
      }
    });

    it("drops a remote participant at once when the room says they left", () => {
      vi.useFakeTimers();
      try {
        const { client, remoteTracks } = pulledRemoteAudio();
        client.voiceGW.emit("client-disconnect", {
          participant_id: remoteAudio.participant_id,
        });
        client.roomGW.emit("participant-left", {
          participantId: remoteAudio.participant_id,
        });
        expect(remoteTracks.at(-1)).toEqual({
          action: "remove",
          trackName: remoteAudio.track_name,
        });
        // The cancelled grace drops nothing later.
        vi.advanceTimersByTime(5_000);
        expect(remoteTracks).toHaveLength(2);
        client.disconnect("component-unmount");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("turns a remote VoiceGW disconnect into speaking-off", () => {
    const client = new SFUClient("test-room");
    const onSpeaking = vi.fn();
    client.on("speaking", onSpeaking);

    client.voiceGW.emit("speaking", {
      participantId: "remote-participant",
      speaking: 1,
    });
    client.voiceGW.emit("client-disconnect", {
      participant_id: "remote-participant",
    });

    expect(onSpeaking).toHaveBeenLastCalledWith({
      participantId: "remote-participant",
      speaking: 0,
    });
    client.disconnect("component-unmount");
  });

  it("replaces PartyTracks on a RoomGW participant generation and reconciles once", async () => {
    const transports: TestPartyTracksTransport[] = [];
    const createPartyTracksTransport = vi.fn(() => {
      const transport = new TestPartyTracksTransport();
      transports.push(transport);
      return transport;
    });
    const client = new SFUClient("test-room", {
      createPartyTracksTransport,
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const send = vi.spyOn(client.voiceGW, "send");
    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const stream = new MockMediaStream([microphone]) as unknown as MediaStream;
    const reconciliationPublications: Promise<void>[] = [];
    const onReconcile = vi.fn(() => {
      reconciliationPublications.push(client.publishTracks(stream, "cam"));
    });
    client.on("voice-reconnected", onReconcile);

    emitMediaReady(client, "participant-generation-1", "voice-token-1");
    await client.publishTracks(stream, "cam");
    emitMediaReady(
      client,
      "participant-generation-2",
      "voice-token-2",
      SECOND_ICE_SERVERS,
    );
    client.voiceGW.emit("voice-ready", { tracks: [] });
    await Promise.all(reconciliationPublications);

    expect(createPartyTracksTransport).toHaveBeenCalledTimes(2);
    expect(transports[0]?.dispose).toHaveBeenCalledOnce();
    expect(transports[1]?.push).toHaveBeenCalledOnce();
    expect(onReconcile).toHaveBeenCalledOnce();
    expect(
      send.mock.calls.some(([message]) =>
        FORBIDDEN_BROWSER_NATIVE_SIGNALING_OPCODES.has(message.op),
      ),
    ).toBe(false);
    client.disconnect("component-unmount");
  });

  it("never pulls its own tracks from an earlier participant generation", () => {
    const transports: TestPartyTracksTransport[] = [];
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => {
        const transport = new TestPartyTracksTransport();
        transports.push(transport);
        return transport;
      },
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const track = (participantId: string): TrackInfo => ({
      participant_id: participantId,
      track_name: `cam-audio-${participantId}`,
      sfu_track_name: `opaque-${participantId}`,
      session_id: `session-${participantId}`,
      kind: "audio",
    });

    emitMediaReady(client, "participant-generation-1", "voice-token-1");
    // A server restart: the room hands out a new participant id, and the
    // voice room still lists the old one's tracks until it prunes them.
    emitMediaReady(client, "participant-generation-2", "voice-token-2");
    client.voiceGW.emit("voice-ready", {
      tracks: [
        track("participant-generation-1"),
        track("participant-generation-2"),
        track("remote"),
      ],
    });

    expect([...(transports[1]?.pullMetadata.keys() ?? [])]).toEqual([
      "cam-audio-remote",
    ]);
    client.disconnect("component-unmount");
  });

  it("pulls screen video once watched, including a watch chosen before the session", () => {
    const transports: TestPartyTracksTransport[] = [];
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => {
        const transport = new TestPartyTracksTransport();
        transports.push(transport);
        return transport;
      },
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const screen = (sharer: string): TrackInfo => ({
      participant_id: sharer,
      track_name: `screen-video-${sharer}`,
      sfu_track_name: `opaque-screen-${sharer}`,
      session_id: `session-${sharer}`,
      kind: "video",
    });

    // Watch is chosen before the PartyTracks session exists.
    client.setRemoteTrackSubscription("screen-video-watched", true);
    emitMediaReady(client, "participant-generation-1", "voice-token-1");
    client.voiceGW.emit("voice-ready", {
      tracks: [screen("watched"), screen("unwatched")],
    });
    expect([...(transports[0]?.pullMetadata.keys() ?? [])]).toEqual([
      "screen-video-watched",
    ]);

    // A new participant generation keeps the viewer's choice.
    emitMediaReady(client, "participant-generation-2", "voice-token-2");
    client.voiceGW.emit("voice-ready", {
      tracks: [screen("watched"), screen("unwatched")],
    });
    expect([...(transports[1]?.pullMetadata.keys() ?? [])]).toEqual([
      "screen-video-watched",
    ]);
    client.disconnect("component-unmount");
  });

  it("updates PartyTracks across a same-generation VoiceGW reconnect and reconciles once", async () => {
    const transport = new TestPartyTracksTransport();
    const createPartyTracksTransport = vi.fn(() => transport);
    const client = new SFUClient("test-room", {
      createPartyTracksTransport,
    });
    const connectVoice = vi
      .spyOn(client.voiceGW, "connectVoice")
      .mockImplementation(() => {});
    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const stream = new MockMediaStream([microphone]) as unknown as MediaStream;
    const reconciliationPublications: Promise<void>[] = [];
    const onReconcile = vi.fn(() => {
      reconciliationPublications.push(client.publishTracks(stream, "cam"));
    });
    client.on("voice-reconnected", onReconcile);

    emitMediaReady(client, "local-participant", "voice-token-1");
    client.voiceGW.emit("disconnected", undefined as never);
    emitMediaReady(
      client,
      "local-participant",
      "voice-token-2",
      SECOND_ICE_SERVERS,
    );
    client.voiceGW.emit("voice-ready", { tracks: [] });
    client.voiceGW.emit("voice-ready", { tracks: [] });
    await Promise.all(reconciliationPublications);

    expect(createPartyTracksTransport).toHaveBeenCalledOnce();
    expect(transport.dispose).not.toHaveBeenCalled();
    expect(transport.updateVoiceToken).toHaveBeenCalledWith("voice-token-2");
    expect(transport.updateIceServers).toHaveBeenCalledWith(SECOND_ICE_SERVERS);
    expect(connectVoice).toHaveBeenCalledTimes(2);
    expect(onReconcile).toHaveBeenCalledOnce();
    expect(transport.push).toHaveBeenCalledOnce();
    client.disconnect("component-unmount");
  });

  it("re-announces a preserved publication before replay pulls after VoiceGW reconnect", async () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const send = vi
      .spyOn(client.voiceGW, "send")
      .mockImplementation((message) => {
        if (message.op === GatewayOp.Video) {
          transport.operationOrder.push("announce:local");
        }
        return true;
      });
    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const stream = new MockMediaStream([microphone]) as unknown as MediaStream;
    const localMetadata: TrackInfo = {
      participant_id: "local-participant",
      track_name: "cam-audio-local-participant",
      sfu_track_name: "opaque-local-audio",
      session_id: "local-session-capability",
      kind: "audio",
    };
    const remoteOffer: TrackInfo = {
      participant_id: "remote-participant",
      track_name: "cam-audio-remote-participant",
      sfu_track_name: "opaque-remote-audio",
      session_id: "remote-session-capability",
      kind: "audio",
    };

    emitMediaReady(client);
    await client.publishTracks(stream, "cam");
    transport.publicationMetadata
      .get(localMetadata.track_name)
      ?.next(localMetadata);
    transport.operationOrder.length = 0;
    send.mockClear();

    client.voiceGW.emit("disconnected", undefined as never);
    client.voiceGW.emit("voice-ready", { tracks: [remoteOffer] });

    expect(transport.operationOrder).toEqual([
      "announce:local",
      "pull:cam-audio-remote-participant",
    ]);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith({
      op: GatewayOp.Video,
      d: { tracks: [localMetadata] },
    });
    expect(transport.push).toHaveBeenCalledOnce();
    client.disconnect("component-unmount");
  });

  it("disconnects idempotently and disposes both public media lifecycles safely", async () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    emitMediaReady(client);
    const roomSend = vi.spyOn(client.roomGW, "send");
    const voiceSend = vi.spyOn(client.voiceGW, "send");
    const roomDisconnect = vi.spyOn(client.roomGW, "disconnect");
    const voiceDisconnect = vi.spyOn(client.voiceGW, "disconnect");

    client.disconnect("user-leave");
    client.disconnect("component-unmount");

    expect(
      roomSend.mock.calls.filter(
        ([message]) => message.op === GatewayOp.ClientDisconnect,
      ),
    ).toHaveLength(1);
    expect(
      voiceSend.mock.calls.filter(
        ([message]) => message.op === GatewayOp.ClientDisconnect,
      ),
    ).toHaveLength(1);
    expect(roomDisconnect).toHaveBeenCalledOnce();
    expect(voiceDisconnect).toHaveBeenCalledOnce();
    expect(transport.dispose).toHaveBeenCalledOnce();
    expect(client.getParticipantId()).toBeNull();
  });

  it("preserves conditional replace and unpublish ownership through PartyTracks", async () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const send = vi.spyOn(client.voiceGW, "send");
    emitMediaReady(client);
    const original = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const stale = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const replacement = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const trackName = "cam-audio-local-participant";
    await client.publishTracks(
      new MockMediaStream([original]) as unknown as MediaStream,
      "cam",
    );

    await expect(
      client.replaceTrackIfCurrent(trackName, stale, replacement),
    ).resolves.toBe(false);
    await expect(
      client.replaceTrackIfCurrent(trackName, original, replacement),
    ).resolves.toBe(true);
    await expect(
      client.unpublishTrackIfCurrent(trackName, original),
    ).resolves.toBe(false);
    await expect(
      client.unpublishTrackIfCurrent(trackName, replacement),
    ).resolves.toBe(true);

    expect(transport.sourceTracks.get(trackName)).toEqual([
      original,
      replacement,
    ]);
    expect(client.getPublishedTrack(trackName)).toBeNull();
    expect(
      send.mock.calls.filter(
        ([message]) => message.op === GatewayOp.StopTracks,
      ),
    ).toHaveLength(1);
    client.disconnect("component-unmount");
  });

  it("starts diagnostics from the PartyTracks peer connection seam", () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const startStatsHub = vi
      .spyOn(client.statsHub, "start")
      .mockImplementation(() => {});
    const resetInboundSentinel = vi.spyOn(
      client.audioSentinel,
      "resetMonitoring",
    );
    const resetOutboundSentinel = vi.spyOn(
      client.outboundAudioSentinel,
      "resetMonitoring",
    );
    const beginConnectionStats = vi.spyOn(
      client.stats,
      "beginConnectionStatsSession",
    );
    // The sentinels no longer own timers: the hub is the only poller.
    const startInboundSentinel = vi.spyOn(client.audioSentinel, "start");
    const startOutboundSentinel = vi.spyOn(
      client.outboundAudioSentinel,
      "start",
    );
    client.roomGW.emit("media-ready", {
      participantId: "local-participant",
      voiceToken: "voice-token",
      iceServers: [{ urls: ["stun:example.test"] }],
    });

    transport.peerConnection$.next(
      new MockRTCPeerConnection() as unknown as RTCPeerConnection,
    );

    expect(startStatsHub).toHaveBeenCalledOnce();
    expect(resetInboundSentinel).toHaveBeenCalled();
    expect(resetOutboundSentinel).toHaveBeenCalled();
    expect(beginConnectionStats).toHaveBeenCalledOnce();
    expect(startInboundSentinel).not.toHaveBeenCalled();
    expect(startOutboundSentinel).not.toHaveBeenCalled();
    client.disconnect("component-unmount");
  });

  it("fans one stats snapshot out to every consumer per hub tick", async () => {
    vi.useFakeTimers();
    try {
      const transport = new TestPartyTracksTransport();
      const client = new SFUClient("test-room", {
        createPartyTracksTransport: vi.fn(() => transport),
      });
      vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
      const pc = new MockRTCPeerConnection() as unknown as RTCPeerConnection;
      const getStats = vi.fn(
        async () => new Map() as unknown as RTCStatsReport,
      );
      (pc as unknown as { getStats: typeof getStats }).getStats = getStats;
      const trackStats = vi.spyOn(client.stats, "ingestTrackStats");
      const connectionStats = vi.spyOn(client.stats, "ingestConnectionStats");
      const inbound = vi.spyOn(client.audioSentinel, "ingest");
      const outbound = vi.spyOn(client.outboundAudioSentinel, "ingest");
      client.roomGW.emit("media-ready", {
        participantId: "local-participant",
        voiceToken: "voice-token",
        iceServers: [{ urls: ["stun:example.test"] }],
      });
      transport.peerConnection$.next(pc);

      await vi.advanceTimersByTimeAsync(0);
      expect(getStats).toHaveBeenCalledTimes(1);
      // 10 s at the healthy 2 s cadence: five more walks, not twenty.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(getStats).toHaveBeenCalledTimes(6);
      for (const consumer of [trackStats, connectionStats, inbound, outbound]) {
        expect(consumer).toHaveBeenCalledTimes(6);
      }
      client.disconnect("component-unmount");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(getStats).toHaveBeenCalledTimes(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed when browser publication has no PartyTracks media session", async () => {
    const client = new SFUClient("test-room");
    const send = vi.spyOn(client.voiceGW, "send");
    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;

    await expect(
      client.publishTracks(
        new MockMediaStream([microphone]) as unknown as MediaStream,
        "cam",
      ),
    ).rejects.toThrow("PartyTracks media is unavailable");
    expect(
      send.mock.calls.some(([message]) =>
        FORBIDDEN_BROWSER_NATIVE_SIGNALING_OPCODES.has(message.op),
      ),
    ).toBe(false);
  });

  it("migrates browser publications acquired before MediaReady without entering legacy SDP", async () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const send = vi.spyOn(client.voiceGW, "send");
    client.connect("Local participant");

    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const camera = new MockMediaStreamTrack(
      "video",
    ) as unknown as MediaStreamTrack;
    const screenAudio = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const screenVideo = new MockMediaStreamTrack(
      "video",
    ) as unknown as MediaStreamTrack;
    const camStream = new MockMediaStream([
      microphone,
      camera,
    ]) as unknown as MediaStream;
    const screenStream = new MockMediaStream([
      screenAudio,
      screenVideo,
    ]) as unknown as MediaStream;
    const reconciliationPublications: Promise<void>[] = [];
    const onVoiceReconnected = vi.fn(() => {
      reconciliationPublications.push(
        client.publishTracks(camStream, "cam"),
        client.publishTracks(screenStream, "screen"),
      );
    });
    client.on("voice-reconnected", onVoiceReconnected);
    const camPublication = client.publishTracks(camStream, "cam");
    const screenPublication = client.publishTracks(screenStream, "screen");
    await Promise.resolve();

    client.roomGW.emit("media-ready", {
      participantId: "local-participant",
      voiceToken: "voice-token",
      iceServers: [{ urls: ["stun:example.test"] }],
    });
    client.voiceGW.emit("voice-ready", { tracks: [] });
    await Promise.all([camPublication, screenPublication]);
    await Promise.all(reconciliationPublications);

    expect(onVoiceReconnected).toHaveBeenCalledOnce();
    expect(transport.push).toHaveBeenCalledTimes(4);
    expect(transport.publicationMetadata.size).toBe(4);
    expect(transport.sourceTracks).toEqual(
      new Map([
        ["cam-audio-local-participant", [microphone]],
        ["cam-video-local-participant", [camera]],
        ["screen-audio-local-participant", [screenAudio]],
        ["screen-video-local-participant", [screenVideo]],
      ]),
    );
    expect(
      send.mock.calls.some(([message]) =>
        FORBIDDEN_BROWSER_NATIVE_SIGNALING_OPCODES.has(message.op),
      ),
    ).toBe(false);
  });

  it("publishes later browser acquisitions immediately when MediaReady arrives first", async () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const onVoiceReconnected = vi.fn();
    client.on("voice-reconnected", onVoiceReconnected);
    client.roomGW.emit("media-ready", {
      participantId: "local-participant",
      voiceToken: "voice-token",
      iceServers: [{ urls: ["stun:example.test"] }],
    });

    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const camera = new MockMediaStreamTrack(
      "video",
    ) as unknown as MediaStreamTrack;
    const screenVideo = new MockMediaStreamTrack(
      "video",
    ) as unknown as MediaStreamTrack;
    await client.publishTracks(
      new MockMediaStream([microphone, camera]) as unknown as MediaStream,
      "cam",
    );
    await client.publishTracks(
      new MockMediaStream([screenVideo]) as unknown as MediaStream,
      "screen",
    );
    client.voiceGW.emit("voice-ready", { tracks: [] });

    expect(transport.sourceTracks).toEqual(
      new Map([
        ["cam-audio-local-participant", [microphone]],
        ["cam-video-local-participant", [camera]],
        ["screen-video-local-participant", [screenVideo]],
      ]),
    );
    expect(onVoiceReconnected).not.toHaveBeenCalled();
  });

  it("registers local publication before replayed remote pulls", () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    const localStream = new MockMediaStream([
      microphone,
    ]) as unknown as MediaStream;
    const remoteOffer: TrackInfo = {
      participant_id: "remote-participant",
      track_name: "cam-audio-remote-participant",
      sfu_track_name: "opaque-remote-audio",
      session_id: "remote-session-capability",
      kind: "audio",
    };
    client.on("voice-reconnected", () => {
      void client.publishTracks(localStream, "cam");
    });

    emitMediaReady(client);
    client.roomGW.emit("ready", {
      participantId: "local-participant",
      sessionId: "local-participant",
      iceServers: FIRST_ICE_SERVERS,
      voiceToken: "voice-token",
      tracksToQueue: [remoteOffer],
      participants: [],
    });
    client.voiceGW.emit("voice-ready", { tracks: [remoteOffer] });

    expect(transport.operationOrder).toEqual([
      "push:cam-audio-local-participant",
      "pull:cam-audio-remote-participant",
    ]);
    client.disconnect("component-unmount");
  });

  it("starts replayed pulls after VoiceReady when there is no local publication", () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const remoteOffer: TrackInfo = {
      participant_id: "remote-participant",
      track_name: "cam-audio-remote-participant",
      sfu_track_name: "opaque-remote-audio",
      session_id: "remote-session-capability",
      kind: "audio",
    };

    emitMediaReady(client);
    client.roomGW.emit("ready", {
      participantId: "local-participant",
      sessionId: "local-participant",
      iceServers: FIRST_ICE_SERVERS,
      voiceToken: "voice-token",
      tracksToQueue: [remoteOffer],
      participants: [],
    });
    expect(transport.operationOrder).toEqual([]);

    client.voiceGW.emit("voice-ready", { tracks: [remoteOffer] });

    expect(transport.operationOrder).toEqual([
      "pull:cam-audio-remote-participant",
    ]);
    client.disconnect("component-unmount");
  });

  it("starts incremental TrackOffered pulls immediately", () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const remoteOffer: TrackInfo = {
      participant_id: "remote-participant",
      track_name: "cam-audio-remote-participant",
      sfu_track_name: "opaque-remote-audio",
      session_id: "remote-session-capability",
      kind: "audio",
    };

    emitMediaReady(client);
    client.voiceGW.emit("voice-ready", { tracks: [] });
    client.voiceGW.emit("track-offered", remoteOffer);

    expect(transport.operationOrder).toEqual([
      "pull:cam-audio-remote-participant",
    ]);
    client.disconnect("component-unmount");
  });

  it("uses one PartyTracks transport for immediate publication, remote pulls, replacement, and leave", async () => {
    const transport = new TestPartyTracksTransport();
    const createPartyTracksTransport = vi.fn(() => transport);
    const options: SFUClientOptions = { createPartyTracksTransport };
    const client = new SFUClient("test-room", options);
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const send = vi.spyOn(client.voiceGW, "send");
    const onRemoteTrack = vi.fn();
    client.on("remote-track", onRemoteTrack);

    client.roomGW.emit("media-ready", {
      participantId: "local-participant",
      voiceToken: "voice-token",
      iceServers: [{ urls: ["stun:example.test"] }],
    });

    expect(createPartyTracksTransport).toHaveBeenCalledOnce();
    const microphone = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    await client.publishTracks(
      new MockMediaStream([microphone]) as unknown as MediaStream,
      "cam",
    );
    expect(transport.sourceTracks.get("cam-audio-local-participant")).toEqual([
      microphone,
    ]);

    const publication: TrackInfo = {
      participant_id: "local-participant",
      track_name: "cam-audio-local-participant",
      sfu_track_name: "opaque-local-audio",
      session_id: "local-session-capability",
      kind: "audio",
    };
    transport.publicationMetadata
      .get(publication.track_name)
      ?.next(publication);
    expect(send).toHaveBeenCalledWith({
      op: 12,
      d: { tracks: [publication] },
    });

    const remoteOffer: TrackInfo = {
      participant_id: "remote-participant",
      track_name: "cam-audio-remote-participant",
      sfu_track_name: "opaque-remote-audio",
      session_id: "remote-session-capability-1",
      kind: "audio",
    };
    client.voiceGW.emit("voice-ready", { tracks: [remoteOffer] });
    expect(transport.pullMetadata.get(remoteOffer.track_name)).toEqual([
      remoteOffer,
    ]);
    expect(
      send.mock.calls.some(([message]) =>
        FORBIDDEN_BROWSER_NATIVE_SIGNALING_OPCODES.has(message.op),
      ),
    ).toBe(false);
    const remoteAudio = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    transport.remoteTracks.get(remoteOffer.track_name)?.next(remoteAudio);
    expect(onRemoteTrack).toHaveBeenCalledWith({
      participantId: "remote-participant",
      track: remoteAudio,
      trackInfo: remoteOffer,
      action: "add",
    });

    client.voiceGW.emit("track-offered", {
      ...remoteOffer,
      session_id: "remote-session-capability-2",
    });
    expect(transport.pullMetadata.get(remoteOffer.track_name)).toHaveLength(2);

    client.voiceGW.emit("stop-tracks", {
      track_names: [remoteOffer.track_name],
      tracks: [
        {
          ...remoteOffer,
          session_id: "remote-session-capability-2",
        },
      ],
    });
    // Withdrawn audio is closed (only video is kept for its next publication).
    expect(remoteAudio.stop).toHaveBeenCalledOnce();
    expect(
      send.mock.calls.some(([message]) =>
        FORBIDDEN_BROWSER_NATIVE_SIGNALING_OPCODES.has(message.op),
      ),
    ).toBe(false);

    const replacement = new MockMediaStreamTrack(
      "audio",
    ) as unknown as MediaStreamTrack;
    await expect(
      client.replaceTrack(publication.track_name, replacement),
    ).resolves.toBe(true);
    expect(transport.sourceTracks.get(publication.track_name)).toEqual([
      microphone,
      replacement,
    ]);

    client.disconnect("user-leave");
    expect(transport.dispose).toHaveBeenCalledOnce();
    expect(client.getParticipantId()).toBeNull();
  });

  it("drops stale legacy pull descriptors without allocating browser peer connections or signaling", async () => {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => transport),
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "isReady", "get").mockReturnValue(true);
    const send = vi.spyOn(client.voiceGW, "send");
    const originalPeerConnection = globalThis.RTCPeerConnection;
    const createPeerConnection = vi.fn(
      function createPeerConnection(): RTCPeerConnection {
        return new MockRTCPeerConnection() as unknown as RTCPeerConnection;
      },
    );
    vi.stubGlobal("RTCPeerConnection", createPeerConnection);
    client.roomGW.emit("media-ready", {
      participantId: "local-participant",
      voiceToken: "voice-token",
      iceServers: [{ urls: ["stun:example.test"] }],
    });
    const legacyTrack = (trackName: string): TrackInfo => ({
      participant_id: "stale-participant",
      track_name: trackName,
      session_id: "stale-legacy-session",
      kind: "audio",
    });

    try {
      client.pullTracks([legacyTrack("legacy-direct")]);
      client.voiceGW.emit("voice-ready", {
        tracks: [legacyTrack("legacy-voice-ready")],
      });
      client.voiceGW.emit("track-offered", legacyTrack("legacy-track-offered"));
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(
        send.mock.calls
          .map(([message]) => message.op)
          .filter((opcode) =>
            FORBIDDEN_BROWSER_NATIVE_SIGNALING_OPCODES.has(opcode),
          ),
      ).toEqual([]);
      expect(createPeerConnection).not.toHaveBeenCalled();
      expect(transport.pullMetadata.size).toBe(0);
    } finally {
      client.disconnect("component-unmount");
      vi.stubGlobal("RTCPeerConnection", originalPeerConnection);
    }
  });
});

describe("SFUClient socket lifecycle", () => {
  it("wakes both call sockets until it disconnects", () => {
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => new TestPartyTracksTransport()),
    });
    vi.spyOn(client.roomGW, "connectRoom").mockImplementation(() => {});
    vi.spyOn(client.voiceGW, "prepareVoice").mockImplementation(() => {});
    const roomWake = vi.spyOn(client.roomGW, "wake");
    const voiceWake = vi.spyOn(client.voiceGW, "wake");
    client.connect("Test User");

    client.wake();
    expect(roomWake).toHaveBeenCalledOnce();
    expect(voiceWake).toHaveBeenCalledOnce();

    client.disconnect("user-leave");
    client.wake();
    expect(roomWake).toHaveBeenCalledOnce();
    expect(voiceWake).toHaveBeenCalledOnce();
  });

  it("reports a refused ticket on either call socket as auth-failed", () => {
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: vi.fn(() => new TestPartyTracksTransport()),
    });
    const authFailed = vi.fn();
    client.on("auth-failed", authFailed);

    client.roomGW.emit("auth-failed", undefined as never);
    client.voiceGW.emit("auth-failed", undefined as never);
    expect(authFailed).toHaveBeenCalledTimes(2);
    client.disconnect("component-unmount");
  });
});

describe("SFUClient track-unavailable recovery", () => {
  const LOCAL_TRACK = "cam-audio-local-participant";

  async function publishingClient() {
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const send = vi.spyOn(client.voiceGW, "send").mockReturnValue(true);
    emitMediaReady(client);
    await client.publishTracks(
      new MockMediaStream([
        new MockMediaStreamTrack("audio"),
      ]) as unknown as MediaStream,
      "cam",
    );
    const answer = (sfuTrackName: string) =>
      transport.publicationMetadata.get(LOCAL_TRACK)?.next({
        participant_id: "local-participant",
        track_name: LOCAL_TRACK,
        sfu_track_name: sfuTrackName,
        session_id: "local-session",
        kind: "audio",
      });
    return { transport, client, send, answer };
  }

  it("republishes its current track once when the voice room asks", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const { transport, client, send, answer } = await publishingClient();
    answer("sfu-1");
    expect(transport.push).toHaveBeenCalledTimes(1);

    client.voiceGW.emit("republish-request", {
      track_name: LOCAL_TRACK,
      sfu_track_name: "sfu-1",
      session_id: "local-session",
    });
    expect(transport.push).toHaveBeenCalledTimes(2);
    // Announced only once the new push is answered.
    expect(announcedSfuTracks(send)).toEqual(["sfu-1"]);
    answer("sfu-2");
    expect(announcedSfuTracks(send)).toEqual(["sfu-1", "sfu-2"]);

    // Another listener's report of the same track, 1 s later.
    now.mockReturnValue(1_001_000);
    client.voiceGW.emit("republish-request", {
      track_name: LOCAL_TRACK,
      sfu_track_name: "sfu-2",
      session_id: "local-session",
    });
    expect(transport.push).toHaveBeenCalledTimes(2);

    now.mockReturnValue(1_005_000);
    client.voiceGW.emit("republish-request", {
      track_name: LOCAL_TRACK,
      sfu_track_name: "sfu-2",
      session_id: "local-session",
    });
    expect(transport.push).toHaveBeenCalledTimes(3);
    client.disconnect("component-unmount");
    now.mockRestore();
  });

  it("replaces a lost microphone only once for overlapping listener reports", async () => {
    const { transport, client, send, answer } = await publishingClient();
    const now = vi.spyOn(Date, "now");
    const marks = vi.spyOn(latency, "markVoice");
    // The room forwards the publication identity, without a listener id.
    const report = (elapsed: number) => {
      now.mockReturnValue(1_000_000 + elapsed);
      client.voiceGW.emit("republish-request", {
        track_name: LOCAL_TRACK,
        sfu_track_name: "sfu-1",
        session_id: "local-session",
      });
    };
    try {
      answer("sfu-1");
      expect(transport.push).toHaveBeenCalledTimes(1);
      report(0);
      report(10);
      report(20);
      expect(transport.push).toHaveBeenCalledTimes(2);
      expect(announcedSfuTracks(send)).toEqual(["sfu-1"]);

      answer("sfu-2");
      report(30);
      report(5_001);
      expect(transport.push).toHaveBeenCalledTimes(2);
      expect(announcedSfuTracks(send)).toEqual(["sfu-1", "sfu-2"]);
      expect(
        marks.mock.calls
          .filter(([stage]) => stage === "republishRequestReceivedAt")
          .map(([, detail]) => [detail?.accepted, detail?.ignored]),
      ).toEqual([
        [true, null],
        [false, "not-published"],
        [false, "not-published"],
        [false, "stale"],
        [false, "stale"],
      ]);
    } finally {
      marks.mockRestore();
      now.mockRestore();
      client.disconnect("component-unmount");
    }
  });

  it("ignores a request for a track that is not its current publication", async () => {
    const { transport, client, answer } = await publishingClient();
    for (const request of [
      { track_name: "cam-audio-someone-else", sfu_track_name: "sfu-1" },
      // Already republished, or the session moved on.
      { track_name: LOCAL_TRACK, sfu_track_name: "sfu-0" },
      { track_name: LOCAL_TRACK, session_id: "old-session" },
    ]) {
      answer("sfu-1");
      client.voiceGW.emit("republish-request", request);
    }
    expect(transport.push).toHaveBeenCalledTimes(1);

    // Pushed but not answered yet: nothing current to replace.
    client.voiceGW.emit("republish-request", { track_name: LOCAL_TRACK });
    expect(transport.push).toHaveBeenCalledTimes(2);
    client.voiceGW.emit("republish-request", { track_name: LOCAL_TRACK });
    expect(transport.push).toHaveBeenCalledTimes(2);
    client.disconnect("component-unmount");
  });

  it("reports a remote track the SFU keeps not finding to the voice room", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(50_000);
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const send = vi.spyOn(client.voiceGW, "send").mockReturnValue(true);
    emitMediaReady(client);
    const remote: TrackInfo = {
      participant_id: "remote",
      track_name: "cam-audio-remote",
      sfu_track_name: "opaque-remote",
      session_id: "session-remote",
      kind: "audio",
    };
    client.voiceGW.emit("track-offered", remote);
    expect(transport.pullMetadata.has("cam-audio-remote")).toBe(true);

    const notFound = {
      sessionId: "session-remote",
      trackName: "opaque-remote",
      errorCode: "not_found_track_error",
    };
    transport.pullErrors$.next(notFound);
    clock.mockReturnValue(51_500);
    transport.pullErrors$.next(notFound);

    const reports = send.mock.calls
      .map(([message]) => message)
      .filter((message) => message.op === GatewayOp.TrackUnavailable);
    expect(reports).toEqual([
      {
        op: GatewayOp.TrackUnavailable,
        d: {
          participant_id: "remote",
          track_name: "cam-audio-remote",
          sfu_track_name: "opaque-remote",
          session_id: "session-remote",
        },
      },
    ]);
    client.disconnect("component-unmount");
    clock.mockRestore();
  });

  it("asks for an empty mic only while its owner is shown unmuted", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const transport = new TestPartyTracksTransport();
    const client = new SFUClient("test-room", {
      createPartyTracksTransport: () => transport,
    });
    vi.spyOn(client.voiceGW, "connectVoice").mockImplementation(() => {});
    const send = vi.spyOn(client.voiceGW, "send").mockReturnValue(true);
    emitMediaReady(client);
    client.voiceGW.emit("track-offered", {
      participant_id: "remote",
      track_name: "cam-audio-remote",
      sfu_track_name: "opaque-remote",
      session_id: "session-remote",
      kind: "audio",
    });
    client.voiceGW.emit("track-offered", {
      participant_id: "remote",
      track_name: "cam-video-remote",
      sfu_track_name: "opaque-camera",
      session_id: "session-remote",
      kind: "video",
    });
    let now = 0;
    /** Empty answers every 5 s, spanning 10 s; the reports they caused. */
    const reportsFromEmptyAnswers = (trackName = "opaque-remote") => {
      send.mockClear();
      for (let answer = 0; answer < 3; answer += 1) {
        now += 5_000;
        clock.mockReturnValue(now);
        transport.pullErrors$.next({
          sessionId: "session-remote",
          trackName,
          errorCode: "empty_track_error",
        });
      }
      return send.mock.calls.filter(
        ([message]) => message.op === GatewayOp.TrackUnavailable,
      ).length;
    };
    const participant = (selfMute: boolean) =>
      ({ id: "remote", self_mute: selfMute }) as VoiceState;

    transport.peerConnectionState$.next("connected");
    // The first known mute state arrives just before a slow reply. The
    // seconds when we did not know whether to expect audio do not count.
    expect(reportsFromEmptyAnswers()).toBe(0);
    client.roomGW.emit("voice-state-update", {
      participant: participant(false),
      action: "join",
    });
    now += 200;
    clock.mockReturnValue(now);
    transport.pullErrors$.next({
      sessionId: "session-remote",
      trackName: "opaque-remote",
      errorCode: "empty_track_error",
      startedAt: now - 8100,
    });
    expect(
      send.mock.calls.filter(
        ([message]) => message.op === GatewayOp.TrackUnavailable,
      ),
    ).toHaveLength(0);
    client.roomGW.emit("voice-state-update", {
      participant: participant(true),
      action: "join",
    });
    expect(reportsFromEmptyAnswers()).toBe(0);
    // The unmute came while the room socket was down.
    client.roomGW.emit("resumed", { participants: [participant(false)] });
    expect(reportsFromEmptyAnswers()).toBe(1);
    // A camera may be off without anyone being told.
    expect(reportsFromEmptyAnswers("opaque-camera")).toBe(0);

    client.disconnect("component-unmount");
    clock.mockRestore();
  });
});
