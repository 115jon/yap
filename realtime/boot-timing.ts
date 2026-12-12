// How a Durable Object's boot shows on a socket upgrade: the
// `Server-Timing` entry and the Hello frame's `timing`.
// The constructor's restore time is paid once per wake, so only the first
// upgrade since the constructor ran reports it.

import type { BootLabel } from "./connect-timing";

export interface BootTimingState {
  /** How long the restore in the constructor took. */
  bootMs: number;
  /** Whether the constructor found sockets that survived hibernation. */
  restoredFromHibernation: boolean;
  /** Whether an upgrade has already reported this boot. */
  reported: boolean;
}

export interface BootReading {
  label: BootLabel;
  ms: number;
}

/**
 * The first upgrade since a wake reports the restore time: `first-since-wake`
 * when the object restored hibernated sockets, `cold` when it started with
 * none. Later upgrades report `0` and `warm`. Marks the boot as reported.
 */
export function readBoot(state: BootTimingState): BootReading {
  if (state.reported) return { label: "warm", ms: 0 };
  state.reported = true;
  return {
    label: state.restoredFromHibernation ? "first-since-wake" : "cold",
    ms: state.bootMs,
  };
}

/**
 * The `Server-Timing` entry for a reading. Named for the object so its
 * `desc` is not taken for the Worker isolate's (`isolate`).
 */
export function bootServerTiming(reading: BootReading): string {
  return `doBoot;dur=${reading.label === "warm" ? "0" : reading.ms.toFixed(1)};desc="${reading.label}"`;
}
