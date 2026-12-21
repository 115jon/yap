/**
 * Which server each voice session of this client is in, recorded with the
 * session. Losing a server must end only a call there, and the store cannot
 * tell: the call's server need not be the active one, and its channel list may
 * not be loaded.
 */

interface LiveSource {
  readonly isLive: boolean;
}

const sessions = new Map<LiveSource, string>();

/** A DM call has no server and records nothing. Returns the undo. */
export function recordVoiceServer(
  session: LiveSource,
  serverId: string | null | undefined,
): () => void {
  if (!serverId) return () => {};
  sessions.set(session, serverId);
  return () => {
    sessions.delete(session);
  };
}

/** Connecting, joined or reconnecting. A held standby is not a call. */
export function hasVoiceSessionOn(serverId: string): boolean {
  return [...sessions].some(([s, id]) => id === serverId && s.isLive);
}
