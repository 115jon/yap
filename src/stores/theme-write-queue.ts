import { apiPatch } from "@/lib/api-client";
import {
  getAppSessionState,
  subscribeAppSessionState,
} from "@/lib/app-session-recovery";
import type { AppTheme } from "@/lib/theme-preferences";
import type { VerifiedBootstrapSession } from "@/stores/chat-actions";
import { useChatStore } from "@/stores/chat-store";

export interface ThemeWrite {
  userId: string;
  themePreference: AppTheme | null;
  themeSyncEnabled: boolean;
}

/** First retry after a failed reverify; doubles up to the cap. */
export const THEME_REVERIFY_RETRY_MS = 1_500;
const REVERIFY_RETRY_MAX_MS = 30_000;

let pending: ThemeWrite | null = null;
/**
 * Writes in flight: they can overlap, so not a flag the first one clears.
 * One entry per write, so a reset mid-write can't leave a count below zero.
 */
const writing = new Set<object>();
let stopWaiting: (() => void) | null = null;
/**
 * Moves whenever a wait ends. A reverify that resolves after its wait ended
 * (a newer choice started another) neither drops that choice nor schedules
 * a retry nothing would ever clear.
 */
let waitGeneration = 0;

function actions() {
  return useChatStore.getState().actions;
}

/** A choice is waiting for its session, or is being sent. */
export function hasHeldThemeWrite(): boolean {
  return pending !== null || writing.size > 0;
}

export async function sendThemeWrite(
  write: ThemeWrite,
  verified: VerifiedBootstrapSession,
): Promise<void> {
  const inFlight = {};
  writing.add(inFlight);
  try {
    await apiPatch(
      "/api/update-profile",
      {
        themePreference: write.themePreference,
        themeSyncEnabled: write.themeSyncEnabled,
      },
      { signal: verified.signal, boundSession: verified },
    );
  } catch {
    if (actions().getVerifiedBootstrapSession(write.userId) === verified)
      void actions().loadCurrentUser();
  } finally {
    writing.delete(inFlight);
  }
}

/** Drops a waiting choice: its session is gone, or a newer write took over. */
export function dropThemeWrite(): void {
  pending = null;
  waitGeneration += 1;
  stopWaiting?.();
  stopWaiting = null;
}

function flush(): void {
  const write = pending;
  if (!write) return;
  const verified = actions().getVerifiedBootstrapSession(write.userId);
  if (!verified) return;
  dropThemeWrite();
  // Verification just reloaded the profile under the choice; put it back
  // before anything renders, then send it.
  useChatStore.getState().dispatch({
    type: "UPDATE_MEMBER_PROFILE",
    userId: write.userId,
    theme_preference: write.themePreference,
    theme_sync_enabled: write.themeSyncEnabled,
  });
  void sendThemeWrite(write, verified);
}

function startWaiting(): void {
  if (stopWaiting) return;
  const generation = ++waitGeneration;
  let running = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    timer = setTimeout(
      () => void reverify(),
      Math.min(THEME_REVERIFY_RETRY_MS * 2 ** attempt++, REVERIFY_RETRY_MAX_MS),
    );
  };
  const reverify = async () => {
    const write = pending;
    if (!write || running) return;
    running = true;
    clearTimeout(timer);
    const outcome = await actions().reverifyThemeSession(write.userId);
    running = false;
    if (generation !== waitGeneration) return;
    if (!pending || outcome === "verified") return;
    if (outcome === "lost") dropThemeWrite();
    else schedule();
  };
  const stopVerified = actions().subscribeVerifiedBootstrap(flush);
  const stopUser = useChatStore.subscribe((state) => {
    if (pending && state.user?.id !== pending.userId) dropThemeWrite();
  });
  const stopSession = subscribeAppSessionState(() => {
    if (getAppSessionState() !== "active") dropThemeWrite();
  });
  const onFocus = () => void reverify();
  window.addEventListener("focus", onFocus);
  // The first attempt waits: a token rotation or the chat bootstrap that is
  // already underway verifies the session itself.
  schedule();
  stopWaiting = () => {
    clearTimeout(timer);
    stopVerified();
    stopUser();
    stopSession();
    window.removeEventListener("focus", onFocus);
  };
}

/**
 * Holds the latest theme choice made while its session cannot be verified,
 * and sends it once the same account's session verifies again: retried with
 * backoff and on window focus, dropped if the account or session is lost.
 */
export function holdThemeWrite(write: ThemeWrite): void {
  pending = write;
  startWaiting();
}

export function resetThemeWriteQueueForTests(): void {
  dropThemeWrite();
  writing.clear();
}
