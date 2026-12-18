import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FIRST_RTP_POLL_MS,
  FIRST_RTP_TIMEOUT_MS,
  startFirstRtpProbe,
} from "../first-rtp-probe";

function report(entries: Array<Record<string, unknown>>): RTCStatsReport {
  return new Map(
    entries.map((entry, index) => [String(index), entry]),
  ) as unknown as RTCStatsReport;
}

function fakePeerConnection(initial: Array<Record<string, unknown>> = []) {
  let current = initial;
  const getStats = vi.fn(async () => report(current));
  return {
    pc: { getStats } as unknown as RTCPeerConnection,
    getStats,
    set(next: Array<Record<string, unknown>>) {
      current = next;
    },
  };
}

const audio = (bytesReceived: number) => ({
  type: "inbound-rtp",
  kind: "audio",
  bytesReceived,
});

describe("startFirstRtpProbe", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports the first inbound audio bytes and stops polling at once", async () => {
    const peer = fakePeerConnection([audio(0)]);
    const onFirstBytes = vi.fn();
    const onTimeout = vi.fn();
    startFirstRtpProbe({
      getPeerConnection: () => peer.pc,
      onFirstBytes,
      onTimeout,
    });

    await vi.advanceTimersByTimeAsync(FIRST_RTP_POLL_MS * 3);
    expect(onFirstBytes).not.toHaveBeenCalled();
    expect(peer.getStats).toHaveBeenCalledTimes(3);

    peer.set([audio(1200)]);
    await vi.advanceTimersByTimeAsync(FIRST_RTP_POLL_MS);
    expect(onFirstBytes).toHaveBeenCalledTimes(1);

    const calls = peer.getStats.mock.calls.length;
    await vi.advanceTimersByTimeAsync(FIRST_RTP_TIMEOUT_MS * 2);
    expect(peer.getStats).toHaveBeenCalledTimes(calls);
    expect(onFirstBytes).toHaveBeenCalledTimes(1);
    expect(onTimeout).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores video and outbound streams", async () => {
    const peer = fakePeerConnection([
      { type: "inbound-rtp", kind: "video", bytesReceived: 5000 },
      { type: "outbound-rtp", kind: "audio", bytesSent: 5000 },
    ]);
    const onFirstBytes = vi.fn();
    startFirstRtpProbe({ getPeerConnection: () => peer.pc, onFirstBytes });

    await vi.advanceTimersByTimeAsync(FIRST_RTP_POLL_MS * 4);
    expect(onFirstBytes).not.toHaveBeenCalled();
  });

  it("stops at the timeout when no audio arrives", async () => {
    const peer = fakePeerConnection([]);
    const onFirstBytes = vi.fn();
    const onTimeout = vi.fn();
    startFirstRtpProbe({
      getPeerConnection: () => peer.pc,
      onFirstBytes,
      onTimeout,
    });

    await vi.advanceTimersByTimeAsync(FIRST_RTP_TIMEOUT_MS);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(onFirstBytes).not.toHaveBeenCalled();

    const calls = peer.getStats.mock.calls.length;
    await vi.advanceTimersByTimeAsync(FIRST_RTP_TIMEOUT_MS);
    expect(peer.getStats).toHaveBeenCalledTimes(calls);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for a peer connection, and stops when told to", async () => {
    const peer = fakePeerConnection([audio(10)]);
    let ready = false;
    const onFirstBytes = vi.fn();
    const stop = startFirstRtpProbe({
      getPeerConnection: () => (ready ? peer.pc : null),
      onFirstBytes,
    });

    await vi.advanceTimersByTimeAsync(FIRST_RTP_POLL_MS * 3);
    expect(peer.getStats).not.toHaveBeenCalled();

    stop();
    ready = true;
    await vi.advanceTimersByTimeAsync(FIRST_RTP_POLL_MS * 3);
    expect(peer.getStats).not.toHaveBeenCalled();
    expect(onFirstBytes).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not stack stats requests while one is still pending", async () => {
    let resolveStats: (value: RTCStatsReport) => void = () => {};
    const getStats = vi.fn(
      () =>
        new Promise<RTCStatsReport>((resolve) => {
          resolveStats = resolve;
        }),
    );
    const pc = { getStats } as unknown as RTCPeerConnection;
    const onFirstBytes = vi.fn();
    startFirstRtpProbe({ getPeerConnection: () => pc, onFirstBytes });

    await vi.advanceTimersByTimeAsync(FIRST_RTP_POLL_MS * 5);
    expect(getStats).toHaveBeenCalledTimes(1);

    resolveStats(report([audio(50)]));
    await vi.advanceTimersByTimeAsync(0);
    expect(onFirstBytes).toHaveBeenCalledTimes(1);
  });
});
