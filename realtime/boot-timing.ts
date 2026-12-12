// `Server-Timing` entry for a socket upgrade, from the Durable Object's boot.
// The constructor's restore time is paid once per wake, so only the first
// upgrade since the constructor ran reports it.

export interface BootTimingState {
  /** How long the restore in the constructor took. */
  bootMs: number;
  /** Whether the constructor found sockets that survived hibernation. */
  restoredFromHibernation: boolean;
  /** Whether an upgrade has already reported this boot. */
  reported: boolean;
}

/**
 * The first upgrade since a wake reports the restore time: `first-since-wake`
 * when the object restored hibernated sockets, `cold` when it started with
 * none. Later upgrades report `0` and `warm`. Marks the boot as reported.
 */
export function bootTimingEntry(state: BootTimingState): string {
  if (state.reported) return 'boot;dur=0;desc="warm"';
  state.reported = true;
  const desc = state.restoredFromHibernation ? "first-since-wake" : "cold";
  return `boot;dur=${state.bootMs.toFixed(1)};desc="${desc}"`;
}
