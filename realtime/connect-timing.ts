// How long a socket connect spent in each place, for the Hello frame and the
// log line both sides write. The Worker checks the ticket and hands the
// upgrade to the Durable Object; the object admits it and accepts the socket.
// Durations in milliseconds, never a clock a client could be asked to trust.
//
// Hello goes out before the 101 is returned, so the Worker's wait on the
// object (`do`) cannot be in it; the Worker logs that one, and sends the
// object what it knows (`verify`, when it handed off, its isolate) in a
// header the Worker always sets itself.

/** Set by the Worker on the request it hands to the object. */
export const UPGRADE_FORWARD_HEADER = "x-yap-upgrade-forward";

/** The longest a reading may claim: anything past it is not a measurement. */
const MAX_READING_MS = 60_000;

export type IsolateLabel = "cold" | "warm";
export type BootLabel = "cold" | "first-since-wake" | "warm";

/** What the Worker measured before it handed the upgrade over. */
export interface UpgradeForward {
  /** Worker received the upgrade → handed it to the object (ticket check). */
  verifyMs: number;
  /** When the Worker handed it over, epoch milliseconds. */
  sentAt: number;
  /** The Worker isolate's state when the request started. */
  isolate: IsolateLabel;
}

/** The Hello frame's `timing`: optional, and clients ignore it. */
export interface ConnectTiming {
  /** Worker received the upgrade → handed it to the object. */
  verify_ms?: number;
  /**
   * Whether the Worker isolate that took the upgrade had served a request
   * before. The Worker's, not the object's: see `boot` for the object.
   */
  worker_isolate?: IsolateLabel;
  /**
   * Worker hand-off → the object started its fetch: transit, waking the
   * object and waiting for its boot. Compares two machines' clocks, so it
   * carries their skew.
   */
  transit_ms?: number;
  /** The object's boot state, for the first upgrade since it started. */
  boot?: BootLabel;
  /** How long the restore in the object's constructor took. */
  boot_ms?: number;
  /** The object's fetch start → the ticket spent and the socket admitted. */
  admit_ms?: number;
  /** The object's fetch start → the socket accepted, Hello about to go. */
  accept_ms?: number;
}

function reading(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  return value >= 0 && value <= MAX_READING_MS ? value : null;
}

/** What kind of room a log line is about; never which room. */
export type RoomLogKind = "dm-call" | "gateway" | "channel";

/**
 * A coarse label for a room slug, safe to log. DM call slugs carry both
 * users' ids and channel slugs name a conversation, so logs get the kind
 * only.
 */
export function roomLogLabel(slug: string): RoomLogKind {
  if (slug.startsWith("dm-call-")) return "dm-call";
  if (slug === "global-gateway") return "gateway";
  return "channel";
}

/** Rounds a duration for the wire: tenths of a millisecond. */
export function roundMs(ms: number): number {
  return Math.round(ms * 10) / 10;
}

/** The header value the Worker sends: `verify=12.3;sent=...;isolate=cold`. */
export function formatUpgradeForward(forward: UpgradeForward): string {
  return [
    `verify=${roundMs(forward.verifyMs)}`,
    `sent=${Math.round(forward.sentAt)}`,
    `isolate=${forward.isolate}`,
  ].join(";");
}

/** The Worker's measurements, or null when the header is absent or unusable. */
export function parseUpgradeForward(
  value: string | null,
): UpgradeForward | null {
  if (!value) return null;
  const fields = new Map<string, string>();
  for (const part of value.split(";")) {
    const at = part.indexOf("=");
    if (at > 0) fields.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  const verifyMs = reading(Number(fields.get("verify")));
  const sentAt = Number(fields.get("sent"));
  const isolate = fields.get("isolate");
  if (verifyMs === null || !Number.isFinite(sentAt)) return null;
  if (isolate !== "cold" && isolate !== "warm") return null;
  return { verifyMs, sentAt, isolate };
}

/** Times what the object does with one upgrade, from the start of its fetch. */
export class UpgradeStopwatch {
  private readonly startedAt = performance.now();
  private readonly startedEpoch = Date.now();
  private admittedAt: number | null = null;

  /** The ticket is spent and the socket admitted. */
  admitted(): void {
    this.admittedAt = performance.now();
  }

  /**
   * The timing for Hello, read as the socket is accepted. `boot` is the
   * object's reading for this upgrade (see `readBoot`), when it keeps one.
   */
  timing(
    forward: UpgradeForward | null,
    boot?: { label: BootLabel; ms: number },
  ): ConnectTiming {
    const now = performance.now();
    const timing: ConnectTiming = {};
    if (forward) {
      timing.verify_ms = roundMs(forward.verifyMs);
      timing.worker_isolate = forward.isolate;
      const transit = reading(this.startedEpoch - forward.sentAt);
      if (transit !== null) timing.transit_ms = roundMs(transit);
    }
    if (boot) {
      timing.boot = boot.label;
      timing.boot_ms = roundMs(boot.ms);
    }
    if (this.admittedAt !== null) {
      timing.admit_ms = roundMs(this.admittedAt - this.startedAt);
    }
    timing.accept_ms = roundMs(now - this.startedAt);
    return timing;
  }
}
