// Another user signing in while this page shows someone else.
//
// Tabs share the stored session token, so a sign-in as a different user in
// another tab (or a token exchange that lands on another account) hands this
// page a new identity while everything it holds (servers, DMs, read state,
// caches, a voice session) belongs to the previous one. Rather than unpick
// each store, the page reloads once and starts clean as the new user.
//
// Only a real id replacing a different real id counts: an id going missing
// (loading, refetching, signed out) never reloads. A sessionStorage mark per
// new id (one reload a minute at most) keeps a page that comes back still
// disagreeing from looping.

const RELOAD_MARK_PREFIX = "yap:identity-reload:";

let shownUserId: string | null = null;

export interface IdentitySwitchEnv {
  reload: () => void;
  storage: Pick<Storage, "getItem" | "setItem"> | null;
}

function defaultEnv(): IdentitySwitchEnv {
  let storage: IdentitySwitchEnv["storage"] = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  return { reload: () => window.location.reload(), storage };
}

/** A reload for the same new user this recently is a loop, not a switch. */
const RELOAD_GUARD_MS = 60_000;

/**
 * Note the user this page is signed in as. Returns true when it reloaded the
 * page because a different user replaced the one it was showing.
 */
export function noteSignedInUser(
  userId: string | null | undefined,
  env: IdentitySwitchEnv = defaultEnv(),
  now: number = Date.now(),
): boolean {
  if (!userId) return false;
  const previous = shownUserId;
  shownUserId = userId;
  if (previous === null || previous === userId) return false;
  // Without storage there is no loop guard, so no reload either.
  if (!env.storage) return false;
  const mark = RELOAD_MARK_PREFIX + userId;
  try {
    const last = Number(env.storage.getItem(mark));
    if (last && now - last < RELOAD_GUARD_MS) return false;
    env.storage.setItem(mark, String(now));
  } catch {
    return false;
  }
  env.reload();
  return true;
}

/** Tests only: forget the user this page was showing. */
export function resetIdentitySwitchForTests(): void {
  shownUserId = null;
}
