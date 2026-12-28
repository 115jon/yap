import { of, Subscription } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionRecovery } from "../session-recovery";
import { PartyTracksTransport } from "../partytracks-transport";
import type { TrackInfo } from "../track-info";

// Drives the real (patched) PartyTracks. The SFU cannot repeat a lost answer,
// so a session whose first offer/answer fails is replaced; one that has an
// answer, or has connected once, is not.

class FakeSessionDescription {
  constructor(readonly init: { type: string; sdp: string }) {}
}

class FakePeerConnection extends EventTarget {
  static instances: FakePeerConnection[] = [];
  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  signalingState: RTCSignalingState = "stable";
  remoteDescription: RTCSessionDescriptionInit | null = null;
  private transceivers = 0;

  constructor() {
    super();
    FakePeerConnection.instances.push(this);
  }

  addTransceiver() {
    return { mid: String(this.transceivers++), sender: { transport: null } };
  }

  getTransceivers() {
    return [];
  }

  async createOffer() {
    if (this.connectionState === "closed") throw new Error("InvalidStateError");
    return { type: "offer", sdp: "client-offer" };
  }

  async setLocalDescription() {}

  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.remoteDescription = description;
  }

  setConnectionState(state: RTCPeerConnectionState) {
    this.connectionState = state;
    this.dispatchEvent(new Event("connectionstatechange"));
  }

  close() {
    this.connectionState = "closed";
  }
}

interface PushRequest {
  session: string;
  names: string[];
  mids: string[];
}

type Reply = (request: PushRequest, signal?: AbortSignal) => Promise<Response>;

const answer: Reply = async ({ session, names, mids }) =>
  json({
    tracks: names.map((trackName, i) => ({
      trackName,
      sessionId: session,
      mid: mids[i],
    })),
    sessionDescription: { type: "answer", sdp: "sfu-answer" },
  });

/** The reply never reaches the client. */
const lost: Reply = async () => {
  throw new TypeError("Failed to fetch");
};

/** No reply at all: only the caller's own abort ends the wait. */
const silent = (signal?: AbortSignal) =>
  new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new Error("aborted")));
  });

const notReady: Reply = async () =>
  json(
    { errorCode: "session_error", errorDescription: "Session is not ready" },
    425,
  );

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/** `push` is asked for each tracks/new, numbered from 1. */
function stubSfu(
  push: (n: number) => Reply,
  newSession?: (
    n: number,
    signal?: AbortSignal,
  ) => Promise<Response> | undefined,
) {
  const sfu = { sessions: 0, pushes: [] as PushRequest[] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/sessions/new")) {
        const n = ++sfu.sessions;
        return (
          newSession?.(n, init?.signal ?? undefined) ??
          json({ sessionId: `S${n}` })
        );
      }
      if (url.includes("/tracks/close")) return json({});
      const body = JSON.parse(String(init?.body)) as {
        tracks: Array<{ trackName: string; mid: string }>;
      };
      const request = {
        session: /\/sessions\/([^/]+)\//.exec(url)?.[1] ?? "?",
        names: body.tracks.map((track) => track.trackName),
        mids: body.tracks.map((track) => track.mid),
      };
      sfu.pushes.push(request);
      return push(sfu.pushes.length)(request, init?.signal ?? undefined);
    }),
  );
  return sfu;
}

describe("a media session whose first offer/answer fails", () => {
  let transport: PartyTracksTransport;
  let subscriptions: Subscription;
  let published: TrackInfo[];

  const push = (trackName: string, kind: "audio" | "video" = "audio") => {
    subscriptions.add(
      transport
        .push(of({ id: trackName, kind } as MediaStreamTrack), {
          participantId: "me",
          trackName,
          kind,
        })
        .subscribe((track) => published.push(track)),
    );
  };
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
  };
  const start = (firstExchange?: SessionRecovery) => {
    transport = new PartyTracksTransport(
      { roomSlug: "room", participantId: "me", voiceToken: "token" },
      { firstExchange },
    );
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    FakePeerConnection.instances = [];
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
    vi.stubGlobal("RTCSessionDescription", FakeSessionDescription);
    subscriptions = new Subscription();
    published = [];
  });

  afterEach(() => {
    subscriptions.unsubscribe();
    transport.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("is replaced when the reply to the first push is lost", async () => {
    const sfu = stubSfu((n) => (n === 1 ? lost : answer));
    start();
    push("mic");
    await wait(1_000);

    expect(sfu.sessions).toBe(2);
    expect(sfu.pushes.map((p) => p.session)).toEqual(["S1", "S2"]);
    // The same SFU track name, so listeners learn of one track, once.
    expect(sfu.pushes[1].names).toEqual(sfu.pushes[0].names);
    expect(published.map((track) => track.session_id)).toEqual(["S2"]);
  });

  it("stops waiting for a silent reply after 6 s", async () => {
    const sfu = stubSfu((n) =>
      n === 1 ? (_request, signal) => silent(signal) : answer,
    );
    start();
    push("mic");
    await wait(5_900);
    expect(sfu.sessions).toBe(1);
    await wait(1_000);

    expect(sfu.sessions).toBe(2);
    expect(published.map((track) => track.session_id)).toEqual(["S2"]);
  });

  it.each(["silence", "403"])(
    "reports 70 s without a session once (%s)",
    async (cause) => {
      const sfu = stubSfu(
        () => answer,
        (_n, signal) =>
          cause === "silence" ? silent(signal) : Promise.resolve(json({}, 403)),
      );
      const onFailed = vi.fn();
      const recovery = new SessionRecovery({ onFailed });
      start(recovery);
      push("mic");
      await wait(69_999);
      expect(onFailed).not.toHaveBeenCalled();
      await wait(1);
      expect(onFailed.mock.calls).toEqual([["still-trying"]]);
      await wait(110_000);
      expect(onFailed).toHaveBeenCalledOnce();
      expect(sfu.sessions).toBe(cause === "silence" ? 18 : 53);
      expect(sfu.pushes).toHaveLength(0);
      recovery.dispose();
    },
  );

  it("reports a silent replacement session wait after a lost first push", async () => {
    let replacementAt = 0;
    const sfu = stubSfu(
      () => lost,
      (n, signal) => {
        if (n === 1) return;
        if (n === 2) replacementAt = Date.now();
        return silent(signal);
      },
    );
    const onFailed = vi.fn();
    const recovery = new SessionRecovery({ onFailed });
    start(recovery);
    push("mic");
    await wait(1_000);
    expect(sfu.sessions).toBe(2);
    expect(sfu.pushes).toHaveLength(1);
    await wait(replacementAt + 69_999 - Date.now());
    expect(onFailed).not.toHaveBeenCalled();
    await wait(1);
    expect(onFailed.mock.calls).toEqual([["still-trying"]]);
    await wait(110_000);
    expect(onFailed).toHaveBeenCalledOnce();
    recovery.dispose();
  });

  it("does not repeat a failure already reported before a silent replacement", async () => {
    const sfu = stubSfu(
      () => lost,
      (n, signal) => (n > 6 ? silent(signal) : undefined),
    );
    const onFailed = vi.fn();
    const recovery = new SessionRecovery({ onFailed });
    start(recovery);
    push("mic");
    await wait(180_000);
    expect(sfu.sessions).toBeGreaterThan(7);
    expect(sfu.pushes).toHaveLength(6);
    expect(onFailed.mock.calls).toEqual([["still-trying"]]);
    recovery.dispose();
  });

  // With the test's fixed jitter request eight is in flight from 65.8 to 75.8 s.
  function holdSession(firstPush: Reply = answer) {
    let release = () => {};
    const sfu = stubSfu(
      (n) => (n === 1 ? firstPush : answer),
      (n, signal) => {
        if (n < 8) return silent(signal);
        if (n === 8)
          return new Promise((resolve) => {
            release = () => resolve(json({ sessionId: "S8" }));
          });
      },
    );
    const stages: string[] = [];
    const recovery = new SessionRecovery({
      onFailed: (stage) => stages.push(stage),
      onRecovered: () => stages.push("recovered"),
    });
    start(recovery);
    push("mic");
    return { sfu, stages, recovery, release: () => release() };
  }

  it.each([69_000, 71_000])(
    "a session arrives at %i ms and connects later",
    async (at) => {
      const { sfu, stages, recovery, release } = holdSession();
      await wait(at);
      expect(sfu.sessions).toBe(8);
      release();
      await wait(2_000);
      const expected = at < 70_000 ? [] : ["still-trying"];
      expect(stages).toEqual(expected);
      expect(published.map((track) => track.session_id)).toEqual(["S8"]);
      FakePeerConnection.instances.at(-1)?.setConnectionState("connected");
      await wait(90_000);
      expect(stages).toEqual(at < 70_000 ? [] : ["still-trying", "recovered"]);
      recovery.dispose();
    },
  );

  it("keeps one notice through a lost first push after a late session", async () => {
    const { stages, recovery, release } = holdSession(lost);
    await wait(71_000);
    release();
    await wait(1_000);
    expect(published.map((track) => track.session_id)).toEqual(["S9"]);
    expect(stages).toEqual(["still-trying"]);
    FakePeerConnection.instances.at(-1)?.setConnectionState("connected");
    expect(stages).toEqual(["still-trying", "recovered"]);
    recovery.dispose();
  });

  it("a rejoin after 30 s gets its own 70 s wait", async () => {
    const signals: AbortSignal[] = [];
    stubSfu(
      () => answer,
      (_n, signal) => {
        signals.push(signal!);
        return silent(signal);
      },
    );
    const onFailed = vi.fn();
    const previous = new SessionRecovery({ onFailed });
    start(previous);
    push("mic");
    await wait(30_000);
    subscriptions.unsubscribe();
    transport.dispose();
    previous.dispose();
    expect(signals.at(-1)?.aborted).toBe(true);
    subscriptions = new Subscription();
    const next = new SessionRecovery({ onFailed });
    start(next);
    push("mic-again");
    await wait(69_999);
    expect(onFailed).not.toHaveBeenCalled();
    await wait(1);
    expect(onFailed.mock.calls).toEqual([["still-trying"]]);
    next.dispose();
  });

  it("a late session whose push is denied replaces the waiting notice", async () => {
    const stages: string[] = [];
    const recovery = new SessionRecovery({
      onFailed: (stage) => stages.push(stage),
    });
    const sfu = stubSfu(
      () => async () => json({}, 403),
      (_n, signal) =>
        Date.now() - startAt < 70_000 ? silent(signal) : undefined,
    );
    const startAt = Date.now();
    start(recovery);
    push("mic");
    await wait(82_000);
    expect(sfu.pushes.length).toBeGreaterThanOrEqual(2);
    expect(stages).toEqual(["still-trying", "denied"]);
    recovery.dispose();
  });

  it("starts the wait when a standby is claimed, even without a publication", async () => {
    let standby = true;
    const sfu = stubSfu(
      () => answer,
      (_n, signal) => silent(signal),
    );
    const onFailed = vi.fn();
    const recovery = new SessionRecovery({ prepared: () => standby, onFailed });
    start(recovery);
    await wait(90_000);
    expect(sfu.sessions).toBeGreaterThan(1);
    expect(sfu.pushes).toHaveLength(0);
    standby = false;
    recovery.restart();
    await wait(69_999);
    expect(onFailed).not.toHaveBeenCalled();
    await wait(1);
    expect(onFailed.mock.calls).toEqual([["still-trying"]]);
    recovery.dispose();
  });

  it("asks again for a session when sessions/new stays silent", async () => {
    const sfu = stubSfu(
      () => answer,
      (n, signal) => (n === 1 ? silent(signal) : undefined),
    );
    start();
    push("mic");
    await wait(5_900);
    expect(sfu.sessions).toBe(1);
    await wait(1_000);

    expect(sfu.sessions).toBe(2);
    expect(published.map((track) => track.session_id)).toEqual(["S2"]);
  });

  it("is kept when a push queued behind a healthy first one gets 425", async () => {
    let release = () => {};
    const sfu = stubSfu((n) => {
      if (n !== 1) return n === 2 ? notReady : answer;
      return (request) =>
        new Promise((resolve) => {
          release = () => resolve(answer(request));
        });
    });
    start();
    push("mic");
    await wait(10);
    push("cam", "video");
    await wait(3_000);
    // One negotiation at a time: the second push waits behind the first, so it
    // cannot be answered 425 while the first one is still on its way.
    expect(sfu.pushes).toHaveLength(1);

    release();
    await wait(10);
    // Sent while the connection is still coming up: not ready yet.
    expect(sfu.pushes).toHaveLength(2);
    FakePeerConnection.instances[0].setConnectionState("connected");
    await wait(30_000);

    expect(sfu.sessions).toBe(1);
    expect(published.map((track) => track.session_id)).toEqual(["S1", "S1"]);
  });

  // The important one: replacing a working session cuts everyone's sound.
  it("is never replaced once it has connected", async () => {
    const sfu = stubSfu((n) => (n === 2 || n === 3 ? lost : answer));
    start();
    push("cam", "video");
    await wait(10);
    FakePeerConnection.instances[0].setConnectionState("connected");
    push("mic");
    await wait(30_000);

    expect(sfu.sessions).toBe(1);
    expect(sfu.pushes.every((p) => p.session === "S1")).toBe(true);
    expect(published).toHaveLength(2);
  });

  it("is tried twice, not six times, when the offer is refused", async () => {
    const sfu = stubSfu(
      () => async () => json({ errorCode: "invalid_offer" }, 400),
    );
    start();
    push("mic");
    await wait(120_000);

    expect(sfu.sessions).toBe(2);
  });

  it("is replaced when it was answered and has not connected in 15 s", async () => {
    const sfu = stubSfu(() => answer);
    start();
    push("mic");
    await wait(14_900);
    expect(sfu.sessions).toBe(1);
    await wait(1_000);

    expect(sfu.sessions).toBe(2);
    expect(published.at(-1)?.session_id).toBe("S2");
  });

  // The video session has a recovery of its own; the call's is handed one.
  it.each(["its own", "a given"])(
    "comes back alone after a 60 s outage, with %s recovery",
    async (which) => {
      let down = true;
      const sfu = stubSfu(() => (down ? async () => json({}, 503) : answer));
      const onFailed = vi.fn();
      const onRecovered = vi.fn();
      start(
        which === "a given"
          ? new SessionRecovery({ onFailed, onRecovered })
          : undefined,
      );
      push("mic");
      await wait(60_000);
      down = false;
      expect(published).toHaveLength(0);

      while (published.length === 0 && sfu.sessions < 20) await wait(1_000);
      FakePeerConnection.instances.at(-1)?.setConnectionState("connected");
      await wait(120_000);

      // Six quickly, then one about every 30 s.
      expect(sfu.sessions).toBe(8);
      expect(published.map((track) => track.session_id)).toEqual(["S8"]);
      if (which === "a given") {
        expect(onFailed.mock.calls).toEqual([["still-trying"]]);
        expect(onRecovered).toHaveBeenCalledOnce();
      }
    },
  );

  it("keeps the session on 401, and uses it once the token is good", async () => {
    let expired = true;
    const sfu = stubSfu(() => (expired ? async () => json({}, 401) : answer));
    const onFailed = vi.fn();
    const recovery = new SessionRecovery({ onFailed });
    start(recovery);
    push("mic");
    await wait(30_000);
    expect(onFailed).toHaveBeenCalledOnce();
    expect(recovery.failed).toBe(true);
    // The library goes on asking on the same session, 10 s apart at most.
    const asked = sfu.pushes.length;
    await wait(30_000);
    expect(sfu.pushes.length).toBeGreaterThan(asked);

    expired = false;
    await wait(10_000);
    expect(sfu.sessions).toBe(1);
    expect(published.map((track) => track.session_id)).toEqual(["S1"]);
    FakePeerConnection.instances[0].setConnectionState("connected");
    expect(recovery.failed).toBe(false);
    expect(onFailed.mock.calls).toEqual([["denied"]]);
  });

  it("opens no session after the call ends with a try in flight", async () => {
    const sfu = stubSfu((n) =>
      n <= 6 ? async () => json({}, 503) : (_request, signal) => silent(signal),
    );
    const recovery = new SessionRecovery();
    start(recovery);
    push("mic");
    while (sfu.pushes.length < 7) await wait(1_000);

    // As leaving a call does it.
    recovery.dispose();
    subscriptions.unsubscribe();
    transport.dispose();
    await wait(300_000);

    expect(sfu.sessions).toBe(7);
    expect(sfu.pushes).toHaveLength(7);
    expect(FakePeerConnection.instances).toHaveLength(7);
  });
});
