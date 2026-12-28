import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SessionRecovery,
  type SessionRecoveryOptions,
} from "../session-recovery";

class FakePeerConnection extends EventTarget {
  connectionState: RTCPeerConnectionState = "new";
  close = vi.fn(() => {
    this.connectionState = "closed";
  });
  connect() {
    this.connectionState = "connected";
    this.dispatchEvent(new Event("connectionstatechange"));
  }
}

/** A recovery and the sessions it asks for, as the library would open them. */
function recoveryWith(options: SessionRecoveryOptions = {}) {
  const heard = {
    onReplacing: vi.fn(),
    onFailed: vi.fn(),
    onRecovered: vi.fn(),
  };
  const recovery = new SessionRecovery({
    random: () => 0.5,
    ...heard,
    ...options,
  });
  const sessions: FakePeerConnection[] = [];
  const open = () => {
    const peerConnection = new FakePeerConnection();
    sessions.push(peerConnection);
    let teardown = () => {};
    teardown = recovery.watch(
      peerConnection as unknown as RTCPeerConnection,
      () => {
        teardown();
        open();
      },
    );
  };
  open();
  const last = () => sessions.at(-1) as unknown as RTCPeerConnection;
  const begin = (kind: "push" | "pull" = "push") =>
    recovery.begin(last(), kind);
  /** One failed first exchange on the current session, and the wait after. */
  const fail = async (status?: number) => {
    const attempt = begin();
    if (status !== undefined) attempt?.onStatus(status);
    attempt?.failed();
    await vi.advanceTimersByTimeAsync(20_000);
  };
  const failTimes = async (n: number, status?: number) => {
    for (let i = 0; i < n; i++) await fail(status);
  };
  return { recovery, sessions, open, begin, fail, failTimes, ...heard };
}

describe("SessionRecovery", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("leaves a session alone once it has an answer or has connected", () => {
    const answered = recoveryWith();
    answered.begin()?.done();
    expect(answered.begin()).toBeUndefined();

    const connected = recoveryWith();
    const attempt = connected.begin();
    connected.sessions[0].connect();
    attempt?.failed();
    expect(connected.begin()).toBeUndefined();
    expect(connected.sessions[0].close).not.toHaveBeenCalled();
  });

  it("opens the second session at once, then waits 1, 2, 4 and 8 s", async () => {
    const { recovery, sessions, begin } = recoveryWith();
    const waits = [150, 1_000, 2_000, 4_000, 8_000];
    for (const [i, wait] of waits.entries()) {
      begin()?.failed();
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(sessions).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sessions).toHaveLength(i + 2);
    }
    expect(recovery.failed).toBe(false);
  });

  it("goes on about every 30 s after six, and says so once", async () => {
    const r = recoveryWith();
    await r.failTimes(6);
    expect(r.sessions).toHaveLength(6);
    expect(r.recovery.failed).toBe(true);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(r.sessions).toHaveLength(7);
    await r.fail();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(r.sessions).toHaveLength(8);
    expect(r.onReplacing).toHaveBeenCalledTimes(5);
    expect(r.onFailed.mock.calls).toEqual([["still-trying"]]);

    r.sessions[7].connect();
    expect(r.recovery.failed).toBe(false);
    expect(r.onRecovered).toHaveBeenCalledOnce();
  });

  it("runs the quick round again on restart, one try at a time", async () => {
    const r = recoveryWith();
    await r.failTimes(6);

    expect(r.recovery.restart()).toBe(false);
    expect(r.sessions).toHaveLength(7);
    // With that try still in flight, the old slow timer adds no session.
    r.recovery.restart();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.sessions).toHaveLength(7);

    r.begin()?.failed();
    await vi.advanceTimersByTimeAsync(150);
    expect(r.sessions).toHaveLength(8);
    expect(r.recovery.failed).toBe(true);
    expect(r.onReplacing).toHaveBeenCalledTimes(5);
  });

  it.each([
    ["a refused offer", {}, 400],
    ["a prepared session", { prepared: () => true }, 503],
  ])("stops at two sessions for %s", async (_name, options, status) => {
    const r = recoveryWith(options);
    await r.failTimes(2, status);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(r.sessions).toHaveLength(2);
    expect(r.onFailed.mock.calls).toEqual([["gave-up"]]);

    expect(r.recovery.restart()).toBe(true);
    expect(r.recovery.failed).toBe(false);
    expect(r.sessions).toHaveLength(3);
  });

  it("counts from zero after a session connects", async () => {
    const { sessions, open, begin, fail } = recoveryWith();
    await fail();
    sessions[1].connect();
    // The library's own rebuild later in the same join (ICE failed).
    open();
    begin()?.failed();
    await vi.advanceTimersByTimeAsync(150);
    expect(sessions).toHaveLength(4);
  });

  it("keeps the session on 401 and 403, and says so at the second", async () => {
    const r = recoveryWith();
    await r.fail(401);
    expect(r.recovery.failed).toBe(false);
    await r.fail(403);
    await r.fail(401);
    expect(r.recovery.failed).toBe(true);
    expect(r.onFailed.mock.calls).toEqual([["denied"]]);
    expect(r.sessions).toHaveLength(1);
    expect(r.sessions[0].close).not.toHaveBeenCalled();

    // A new token: the library's next retry on this session is answered.
    r.begin()?.done();
    expect(r.recovery.failed).toBe(true);
    r.sessions[0].connect();
    r.sessions[0].connect();
    expect(r.recovery.failed).toBe(false);
    expect(r.onRecovered).toHaveBeenCalledOnce();
  });

  it("starts over after a refused token when told", async () => {
    const r = recoveryWith();
    await r.failTimes(2, 401);
    expect(r.recovery.restart()).toBe(true);
    expect(r.recovery.failed).toBe(false);
    expect(r.sessions).toHaveLength(1);
    expect(r.begin()).toBeDefined();
  });

  it("does not report a refused token over a failure already reported", async () => {
    const r = recoveryWith();
    await r.failTimes(6);
    await vi.advanceTimersByTimeAsync(10_000);
    await r.failTimes(2, 401);
    expect(r.onFailed.mock.calls).toEqual([["still-trying"]]);
  });

  it("does not replace a session over a refused pull", async () => {
    const { sessions, begin } = recoveryWith();
    const attempt = begin("pull");
    attempt?.onStatus(200);
    attempt?.failed(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sessions).toHaveLength(1);

    begin("pull")?.failed();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sessions).toHaveLength(2);
  });

  it("limits each request to 6, 8, then 10 s", async () => {
    const { begin, fail } = recoveryWith();
    for (const limit of [6_000, 8_000, 10_000, 10_000]) {
      const attempt = begin();
      await vi.advanceTimersByTimeAsync(limit - 1);
      expect(attempt?.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempt?.signal.aborted).toBe(true);
      await fail();
    }
  });

  it("does not start a join notice when an established session reconnects", async () => {
    const r = recoveryWith();
    r.sessions[0].connect();
    r.recovery.sessionLimitMs();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(r.onFailed).not.toHaveBeenCalled();
  });

  it("limits sessions/new the same way while none is answered", () => {
    const recovery = new SessionRecovery();
    expect([1, 2, 3, 4].map(() => recovery.sessionLimitMs())).toEqual([
      6_000, 8_000, 10_000, 10_000,
    ]);
  });

  it.each([1, 6])(
    "does nothing after dispose (%i failed)",
    async (failures) => {
      const r = recoveryWith();
      await r.failTimes(failures - 1);
      r.begin()?.failed();
      const sessions = r.sessions.length;
      r.recovery.dispose();
      r.recovery.restart();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(r.sessions).toHaveLength(sessions);
      expect(r.begin()).toBeUndefined();
    },
  );
});
