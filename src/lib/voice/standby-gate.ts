import {
  getAppSessionState,
  subscribeAppSessionState,
} from "@/lib/app-session-recovery";

/**
 * When warm voice standby sessions may exist: the tab is visible and online,
 * the app session is active, and someone used the page in the last
 * {@link STANDBY_INTERACTION_WINDOW_MS}. A visible page load counts once
 * (see {@link noteStandbyPageLoad}). A tab left open and untouched holds no
 * session; the next pointer, key or touch opens the gate again. Light on
 * purpose: the shell reads it before any voice code loads.
 */
export const STANDBY_INTERACTION_WINDOW_MS = 60_000;
/** How long a hidden tab keeps its session: an alt-tab and back keeps it. */
export const STANDBY_HIDDEN_GRACE_MS = 15_000;
/** Least time from the gate closing (its sessions dropped) to reopening. */
export const STANDBY_REOPEN_COOLDOWN_MS = 10_000;

/** The voice channel this account last pointed at, focused or pressed. */
export interface StandbyIntent {
  readonly userId: string;
  readonly serverId: string;
  readonly channelId: string;
}

const INTERACTION_EVENTS = ["pointerdown", "keydown", "touchstart"] as const;
const LISTENER_OPTIONS = { capture: true, passive: true } as const;

let lastInteractionAt = Number.NEGATIVE_INFINITY;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let open = false;
/** When the tab was hidden, while it still is; within the grace it counts as shown. */
let hiddenAt: number | undefined;
let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
let closedAt = Number.NEGATIVE_INFINITY;
let reopenTimer: ReturnType<typeof setTimeout> | undefined;
let pageLoadNoted = false;
let intent: StandbyIntent | null = null;
const listeners = new Set<() => void>();
let stopWatching: (() => void) | undefined;

function interactedRecently(): boolean {
  return Date.now() - lastInteractionAt < STANDBY_INTERACTION_WINDOW_MS;
}

function shownOrInGrace(): boolean {
  if (document.visibilityState === "visible") return true;
  return (
    hiddenAt !== undefined && Date.now() - hiddenAt < STANDBY_HIDDEN_GRACE_MS
  );
}

function coolingDown(): boolean {
  return Date.now() - closedAt < STANDBY_REOPEN_COOLDOWN_MS;
}

function computeOpen(): boolean {
  if (typeof document === "undefined") return false;
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  return (
    shownOrInGrace() &&
    !coolingDown() &&
    online &&
    getAppSessionState() === "active" &&
    interactedRecently()
  );
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function update(): void {
  const next = computeOpen();
  if (next === open) return;
  open = next;
  if (!next) {
    // A closed gate forgets what was pointed at: the next warm-up ranks
    // channels afresh.
    intent = null;
    // Closing drops the sessions: the next warm waits out the cooldown, so
    // a tab toggled back and forth rebuilds at most once per cooldown.
    closedAt = Date.now();
    clearTimeout(reopenTimer);
    if (stopWatching) {
      reopenTimer = setTimeout(() => {
        reopenTimer = undefined;
        update();
      }, STANDBY_REOPEN_COOLDOWN_MS);
    }
  }
  notify();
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

/**
 * Pointing at, focusing or pressing a voice channel row: use of the page,
 * and the channel the warm session should be for. The shell warms it at
 * once, without waiting for an idle moment (see VoiceStandbyLauncher); the
 * gate's other bounds (visible, online, signed in, the reopen cooldown)
 * still hold. Only the account it was noted for ranks it.
 */
export function noteStandbyIntent(next: StandbyIntent): void {
  const changed =
    intent?.userId !== next.userId ||
    intent.serverId !== next.serverId ||
    intent.channelId !== next.channelId;
  if (changed) {
    intent = {
      userId: next.userId,
      serverId: next.serverId,
      channelId: next.channelId,
    };
  }
  const wasOpen = open;
  noteStandbyInteraction();
  // Opening already told the listeners; otherwise tell them of the new
  // channel. A closed gate keeps it until it opens (the cooldown).
  if (changed && open === wasOpen) notify();
}

/** The channel last pointed at while the gate was open (or since). */
export function getStandbyIntent(): StandbyIntent | null {
  return intent;
}

/**
 * The page finished loading for a verified account: once per page, and
 * only while the tab is visible, online and signed in, the load counts as
 * use of the page. The shell calls it on an idle moment after the chat
 * bootstrap, so an occupied channel warms right after boot and is dropped
 * a minute later unless the page is used. A load in a hidden tab does not
 * count; showing the tab later is not use of the page either.
 */
export function noteStandbyPageLoad(): void {
  if (pageLoadNoted || typeof document === "undefined") return;
  pageLoadNoted = true;
  if (document.visibilityState !== "visible") return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  if (getAppSessionState() !== "active") return;
  noteStandbyInteraction();
}

/** A tab hidden past the grace drops its sessions and needs a touch again. */
function endHiddenGrace(): void {
  lastInteractionAt = Number.NEGATIVE_INFINITY;
  update();
}

function onVisibilityChange(): void {
  clearTimeout(hiddenTimer);
  hiddenTimer = undefined;
  if (document.visibilityState !== "visible") {
    hiddenAt ??= Date.now();
    const remaining = hiddenAt + STANDBY_HIDDEN_GRACE_MS - Date.now();
    hiddenTimer = setTimeout(() => {
      hiddenTimer = undefined;
      endHiddenGrace();
    }, remaining);
    update();
    return;
  }
  // Back within the grace (an alt-tab) keeps the session. Coming back later
  // is not use of the page: the gate waits for a touch.
  const away = hiddenAt === undefined ? 0 : Date.now() - hiddenAt;
  hiddenAt = undefined;
  if (away >= STANDBY_HIDDEN_GRACE_MS) endHiddenGrace();
  else update();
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
    clearTimeout(hiddenTimer);
    hiddenTimer = undefined;
    hiddenAt = undefined;
    clearTimeout(reopenTimer);
    reopenTimer = undefined;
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
  pageLoadNoted = false;
  intent = null;
  clearTimeout(expiryTimer);
  expiryTimer = undefined;
  clearTimeout(hiddenTimer);
  hiddenTimer = undefined;
  hiddenAt = undefined;
  clearTimeout(reopenTimer);
  reopenTimer = undefined;
  closedAt = Number.NEGATIVE_INFINITY;
  open = computeOpen();
}
