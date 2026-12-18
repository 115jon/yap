/**
 * How long the join's first-RTP probe runs, and how often it asks the peer
 * connection for stats. The 2 s stats poll (StatsHub) is too coarse to time
 * the first audio of a join, so a short poll runs for the join window only.
 */
export const FIRST_RTP_POLL_MS = 25;
export const FIRST_RTP_TIMEOUT_MS = 5_000;

interface FirstRtpProbeOptions {
  /** The call's peer connection; may be null until PartyTracks makes it. */
  getPeerConnection: () => RTCPeerConnection | null;
  /** The first inbound audio bytes arrived. */
  onFirstBytes: () => void;
  /** The window ended with no inbound audio. */
  onTimeout?: () => void;
  intervalMs?: number;
  timeoutMs?: number;
}

function hasInboundAudioBytes(stats: RTCStatsReport): boolean {
  for (const report of stats.values()) {
    if (report.type !== "inbound-rtp") continue;
    const inbound = report as RTCInboundRtpStreamStats & { mediaType?: string };
    if (
      (inbound.kind === "audio" || inbound.mediaType === "audio") &&
      (inbound.bytesReceived ?? 0) > 0
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Polls the peer connection for the first inbound audio bytes, from the call
 * of this function until they arrive or the window times out, then stops for
 * good. Never runs between joins. Returns a function that stops it early.
 */
export function startFirstRtpProbe(options: FirstRtpProbeOptions): () => void {
  const intervalMs = options.intervalMs ?? FIRST_RTP_POLL_MS;
  const timeoutMs = options.timeoutMs ?? FIRST_RTP_TIMEOUT_MS;
  let stopped = false;
  let asking = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let deadline: ReturnType<typeof setTimeout> | null = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) clearInterval(timer);
    if (deadline !== null) clearTimeout(deadline);
    timer = null;
    deadline = null;
  };

  const poll = () => {
    if (stopped || asking) return;
    const peerConnection = options.getPeerConnection();
    if (!peerConnection) return;
    asking = true;
    peerConnection
      .getStats()
      .then((stats) => {
        if (stopped || !hasInboundAudioBytes(stats)) return;
        stop();
        options.onFirstBytes();
      })
      .catch(() => {
        // A closing connection rejects; the window's deadline ends the probe.
      })
      .finally(() => {
        asking = false;
      });
  };

  timer = setInterval(poll, intervalMs);
  deadline = setTimeout(() => {
    if (stopped) return;
    stop();
    options.onTimeout?.();
  }, timeoutMs);
  return stop;
}
