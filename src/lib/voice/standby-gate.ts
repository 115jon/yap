import {
  getAppSessionState,
  subscribeAppSessionState,
} from "@/lib/app-session-recovery";

/**
 * When warm voice standby sessions may exist: the tab is visible and online,
 * the app session is active, and someone used the page in the last
 * {@link STANDBY_INTERACTION_WINDOW_MS}. A tab left open and untouched holds
 * no session; the next pointer, key or touch opens the gate again. Light on
 * purpose: the shell reads it before any voice code loads.
 */
export const STANDBY_INTERACTION_WINDOW_MS = 60_000;

const INTERACTION_EVENTS = ["pointerdown", "keydown", "touchstart"] as const;
const LISTENER_OPTIONS = { capture: true, passive: true } as const;

let lastInteractionAt = Number.NEGATIVE_INFINITY;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let open = false;
const listeners = new Set<() => void>();
let stopWatching: (() => void) | undefined;

function interactedRecently(): boolean {
  return Date.now() - lastInteractionAt < STANDBY_INTERACTION_WINDOW_MS;
}

function computeOpen(): boolean {
  if (typeof document === "undefined") return false;
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  return (
    document.visibilityState === "visible" &&
    online &&
    getAppSessionState() === "active" &&
    interactedRecently()
  );
}

function update(): void {
  const next = computeOpen();
  if (next === open) return;
  open = next;
  for (const listener of [...listeners]) listener();
}

/** One timer for the window's end, not one per event. */
function scheduleExpiry(): void {
  if (expiryTimer !== undefined || !stopWatching) return;
  const remaining =
    lastInteractionAt + STANDBY_INTERACTION_WINDOW_MS - Date.now();
  if (remaining <= 0) return;
  expiryTimer = setTimeout(() => {
    expiryTimer = undefined;
    if (interactedRecently()) scheduleExpiry();
    else update();
  }, remaining);
}

/** The user did something with the page (or pointed at a voice channel). */
export function noteStandbyInteraction(): void {
  lastInteractionAt = Date.now();
  scheduleExpiry();
  update();
}

function onVisibilityChange(): void {
  // Coming back to a tab is not use of it: the gate waits for a touch.
  if (document.visibilityState !== "visible") {
    lastInteractionAt = Number.NEGATIVE_INFINITY;
  }
  update();
}

function watch(): () => void {
  for (const type of INTERACTION_EVENTS) {
    window.addEventListener(type, noteStandbyInteraction, LISTENER_OPTIONS);
  }
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("online", update);
  window.addEventListener("offline", update);
  const stopSession = subscribeAppSessionState(update);
  return () => {
    for (const type of INTERACTION_EVENTS) {
      window.removeEventListener(
        type,
        noteStandbyInteraction,
        LISTENER_OPTIONS,
      );
    }
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("online", update);
    window.removeEventListener("offline", update);
    stopSession();
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
  };
}

export function subscribeStandbyGate(listener: () => void): () => void {
  listeners.add(listener);
  if (!stopWatching && typeof window !== "undefined") {
    stopWatching = watch();
    open = computeOpen();
    scheduleExpiry();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopWatching?.();
    stopWatching = undefined;
  };
}

export function isStandbyGateOpen(): boolean {
  return listeners.size > 0 ? open : computeOpen();
}

export function resetStandbyGateForTests(): void {
  lastInteractionAt = Number.NEGATIVE_INFINITY;
  clearTimeout(expiryTimer);
  expiryTimer = undefined;
  open = computeOpen();
}
