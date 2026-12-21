import { apiPatch } from "@/lib/api-client";
import { useSoundSettingsStore } from "@/stores/useSoundSettingsStore";

// ============================================================================
// "Voice channel joins" lives on the account (users.voice_join_notify) so the
// server push and every device read one value. The sound store keeps the
// local copy the in-app card reads; this module keeps the two in step.
//
// Before the setting reached the server it was only local. A device that
// switched it off must not be turned back on by the server's default, so the
// first time a device sees the server value it pushes a local "off" up once
// and records that locally, and never again.
// ============================================================================

const MIGRATED_KEY_PREFIX = "voice-join-notify-synced:";

function migrationDone(userId: string): boolean {
  try {
    return window.localStorage.getItem(MIGRATED_KEY_PREFIX + userId) === "1";
  } catch {
    return false;
  }
}

function markMigrated(userId: string): void {
  try {
    window.localStorage.setItem(MIGRATED_KEY_PREFIX + userId, "1");
  } catch {
    // Storage is unavailable: the worst case is one more repeat of the push.
  }
}

function localValue(userId: string): boolean {
  return useSoundSettingsStore.getState().getSettings(userId).voiceChannelJoins;
}

function setLocal(userId: string, value: boolean): void {
  if (localValue(userId) === value) return;
  useSoundSettingsStore
    .getState()
    .updateSettings({ voiceChannelJoins: value }, userId);
}

/**
 * The account's value arrived with `/api/users/me`. `undefined` is a server
 * that predates the setting: leave the local copy alone.
 */
export function reconcileVoiceJoinNotify(
  userId: string,
  server: boolean | undefined,
): void {
  if (server === undefined) return;
  if (!migrationDone(userId)) {
    if (!localValue(userId) && server) {
      // Local off, account on (the default): the local choice wins, once.
      void apiPatch("/api/update-profile", { voiceJoinNotify: false }).then(
        () => markMigrated(userId),
        () => {
          // Offline or signed out: try again at the next load.
        },
      );
      return;
    }
    markMigrated(userId);
  }
  setLocal(userId, server);
}

/** The account's value changed from another session (own sessions only). */
export function applyVoiceJoinNotifyUpdate(
  userId: string,
  value: unknown,
): void {
  if (typeof value !== "boolean") return;
  setLocal(userId, value);
}

/**
 * The user flipped the switch here. The local copy changes at once and is
 * put back if the server refuses, so the error reaches the caller.
 */
export async function setVoiceJoinNotify(
  userId: string,
  next: boolean,
): Promise<void> {
  const previous = localValue(userId);
  // An explicit choice settles the one-time migration for good.
  markMigrated(userId);
  setLocal(userId, next);
  try {
    await apiPatch("/api/update-profile", { voiceJoinNotify: next });
  } catch (error) {
    setLocal(userId, previous);
    throw error;
  }
}
