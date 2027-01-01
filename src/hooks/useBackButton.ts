import { useEffect, useRef } from "react";

/**
 * Represents a function that handles a back button press.
 * It should return `true` if the event is consumed, `false` otherwise.
 */
type BackHandler = () => boolean;

const backHandlers: BackHandler[] = [];
let hasRegisteredGlobalListener = false;

// All active handlers share one browser history entry. Keeping one entry for
// the stack avoids one handler's delayed cleanup consuming another handler's
// entry during rapid dialog transitions.
let ownsHistoryEntry = false;
// history.length right after our entry was pushed, and the id in its state.
// The entry is still ours to pop when its state is unchanged, or (a router
// replaced its state) when nothing was pushed since: a push always lands at
// the end, so a longer history means the app navigated on top of it.
let ownedHistoryLength = 0;
let ownedHistoryId = 0;
/** The state of the entry below ours, to know it again. */
let stateBelow = "";
/** Our own step back on its way: where it lands, and the address for there. */
let ownStep: { below: string; shown: string } | null = null;
/** Browsers stop growing history.length here (Chromium and Firefox: 50). */
const HISTORY_LENGTH_CAP = 50;
let programmaticPopPending = false;
let historyCleanupTimeout: ReturnType<typeof setTimeout> | null = null;

const address = () =>
  window.location.pathname + window.location.search + window.location.hash;

let carriesAddress = false;
/**
 * Our entry may have been given another address (a chat switch, a redirect).
 * The one below stands for the same place, so our own step back gives it that
 * address too. Call it before the router is created.
 */
export function carryAddressOnOwnStep() {
  if (typeof window === "undefined" || carriesAddress) return;
  carriesAddress = true;
  window.addEventListener("popstate", () => {
    const step = ownStep;
    ownStep = null;
    const { state } = window.history;
    if (!step || JSON.stringify(state) !== step.below) return;
    if (address() === step.shown) return;
    // Not the router's own replaceState: it hears of this step anyway, and
    // would load the place twice.
    History.prototype.replaceState.call(window.history, state, "", step.shown);
  });
}

function ensureHistoryEntry() {
  if (typeof window === "undefined" || ownsHistoryEntry) {
    return;
  }

  ownedHistoryId += 1;
  stateBelow = JSON.stringify(window.history.state);
  window.history.pushState(
    { backHandlerOpen: true, backHandlerId: ownedHistoryId },
    "",
  );
  ownsHistoryEntry = true;
  ownedHistoryLength = window.history.length;
}

function releaseHistoryEntry() {
  if (
    typeof window === "undefined" ||
    !ownsHistoryEntry ||
    historyCleanupTimeout !== null
  ) {
    return;
  }

  historyCleanupTimeout = setTimeout(() => {
    historyCleanupTimeout = null;
    // The page (or a test environment) can be gone by the time this runs.
    if (typeof window === "undefined") return;
    if (backHandlers.length > 0 || !ownsHistoryEntry) return;

    ownsHistoryEntry = false;
    // Pop only while our entry is still the current one. If the app pushed a
    // route over it (a section change with a panel open), going back would
    // undo that navigation; the stale entry (same URL) is left instead.
    const state = window.history.state as { backHandlerId?: number } | null;
    const unchanged = state?.backHandlerId === ownedHistoryId;
    const nothingPushed =
      window.history.length === ownedHistoryLength &&
      ownedHistoryLength < HISTORY_LENGTH_CAP;
    if (!unchanged && !nothingPushed) return;
    const step = { below: stateBelow, shown: address() };
    ownStep = step;
    // It arrives within milliseconds, or not at all.
    setTimeout(() => {
      if (ownStep === step) ownStep = null;
    }, 1_000);
    programmaticPopPending = true;
    try {
      window.history.go(-1);
    } catch {
      programmaticPopPending = false;
      ownStep = null;
    }
  }, 10);
}

function cancelHistoryRelease() {
  if (historyCleanupTimeout === null) return;
  clearTimeout(historyCleanupTimeout);
  historyCleanupTimeout = null;
}

function initGlobalBackListener() {
  if (typeof window === "undefined" || hasRegisteredGlobalListener) return;

  hasRegisteredGlobalListener = true;

  // Web Browser Listener (handles browser back button or Android back button in PWA)
  window.addEventListener("popstate", () => {
    if (programmaticPopPending) {
      programmaticPopPending = false;
      return;
    }

    ownsHistoryEntry = false;
    const handled = executeBackHandlers();
    if (handled) {
      // Allow React to remove a handler that closed before deciding whether
      // another active handler needs a replacement entry.
      setTimeout(() => {
        if (backHandlers.length > 0) ensureHistoryEntry();
      }, 0);
    }
  });
}

const toSignIn = () => window.location.replace("/sign-in");
const onShownAgain = (event: PageTransitionEvent) => {
  if (event.persisted) toSignIn();
};

/**
 * After a sign-out: loads the sign-in page in place of this one. Our own step
 * back would cancel that load (Chromium), so our entry is given up and becomes
 * the sign-in's. Back can still bring this page out of the browser's cache
 * (Firefox); it then goes to the sign-in once more.
 */
export function leaveForSignIn() {
  ownsHistoryEntry = false;
  window.addEventListener("pageshow", onShownAgain);
  toSignIn();
}

/**
 * Registers a handler to be called when the hardware back button is pressed.
 * The handler should return `true` to consume the event, or `false` to pass it on.
 * Handlers are evaluated in reverse order of registration (LIFO stack).
 */
export function registerBackHandler(handler: BackHandler) {
  initGlobalBackListener();
  backHandlers.push(handler);
  return () => {
    const index = backHandlers.indexOf(handler);
    if (index > -1) {
      backHandlers.splice(index, 1);
    }
  };
}

export function executeBackHandlers(): boolean {
  // Loop backwards to execute the most recently added handler first
  for (let i = backHandlers.length - 1; i >= 0; i--) {
    const handler = backHandlers[i];
    if (handler()) {
      return true; // Handled
    }
  }
  return false;
}

export function useBackButton(handler: BackHandler, active: boolean = true) {
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    if (!active) return;

    cancelHistoryRelease();
    ensureHistoryEntry();

    const proxyHandler = () => {
      return handlerRef.current();
    };

    const cleanup = registerBackHandler(proxyHandler);

    return () => {
      cleanup();

      releaseHistoryEntry();
    };
  }, [active]);
}

/** Registers a dialog host above the screen's base back handler. */
export function useDialogBackButton(
  open: boolean,
  onClose: () => void,
  isTopmost?: () => boolean,
) {
  useBackButton(() => {
    if (isTopmost && !isTopmost()) return false;
    onClose();
    return true;
  }, open);
}
