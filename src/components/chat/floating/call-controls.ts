/**
 * The call's control bars. Floating players give way to them, because Leave
 * has to be reachable however a player got there. A bar can appear under a
 * player that is already parked, so each one says when it comes and goes.
 */

const bars = new Set<HTMLElement>();
const listeners = new Set<() => void>();
let version = 0;

function publish() {
  version += 1;
  listeners.forEach((listener) => listener());
}

/** Callback ref for an element that holds call controls. */
export function callControlsRef(
  element: HTMLElement | null,
): (() => void) | undefined {
  if (!element) return undefined;
  bars.add(element);
  publish();
  return () => {
    bars.delete(element);
    publish();
  };
}

export function subscribeCallControls(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Changes whenever a bar mounts or unmounts. */
export const callControlsVersion = () => version;

export const callControlElements = () => [...bars];
