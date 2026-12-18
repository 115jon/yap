/**
 * Mixed builds: tabs of an older build (no auth record, one bearer slot per
 * publishable key) open beside this one, or a rollback to such a build.
 *
 * REMOVE ON 2026-12-31, 14 days after the first release with the auth record
 * shipped (2026-12-17): by then no older tab is still open and a rollback past
 * it is not planned. Removing
 * it drops this module, and in desktop-auth.ts its loader, the legacy
 * slots and broadcast key, and `legacyAdoption` and `noteLegacyBearer` in
 * auth-state.ts.
 *
 * Loaded off the boot path (desktop-auth.ts): at once when this browser holds
 * an older build's slot or unanswered sign-out, after the first paint
 * otherwise, or when an older tab writes. Whatever an older tab did before
 * it loads is still in storage, and its sign-outs were heard: both are
 * answered as it starts.
 */
import {
  authStorageUnavailable,
  epochOf,
  readAuthState,
  subscribeAuthState,
  transition,
  type AuthState,
} from "@/lib/auth-state";
import {
  BROADCAST_TAG,
  LEGACY_LOGOUT_BROADCAST_KEY,
  legacyKeys,
  legacyToken,
} from "@/lib/desktop-auth";

/**
 * An older build's tab signed out of the session this record holds. It
 * clears its own slot only, so without this a tab of this build would stay
 * signed in, and a refusal before the cookie is ended would mint again.
 */
function followLegacySignOut(event: StorageEvent) {
  if (
    event.key !== LEGACY_LOGOUT_BROADCAST_KEY ||
    event.storageArea !== localStorage ||
    !event.newValue ||
    event.newValue.endsWith(BROADCAST_TAG)
  )
    return;
  const record = readAuthState();
  // Older builds write the time of their sign-out: one from before this
  // account signed in is not about it.
  const sent = Number(event.newValue);
  if (record?.at && Number.isFinite(sent) && sent < record.at) return;
  void followOlderBuildSignOut(record);
}

/**
 * Signs out after an older build's broadcast, then replaces it with this
 * build's own: answered, it is not followed again by a tab that starts later.
 */
async function followOlderBuildSignOut(record: AuthState | null) {
  if (!(await signOutAccount(record))) return;
  try {
    const stored = localStorage.getItem(LEGACY_LOGOUT_BROADCAST_KEY);
    if (stored && !stored.endsWith(BROADCAST_TAG))
      localStorage.setItem(
        LEGACY_LOGOUT_BROADCAST_KEY,
        `${Date.now()}${BROADCAST_TAG}`,
      );
  } catch {}
}

/**
 * Signs out the account `record` holds. A write that keeps the account (a
 * renewed expiry, a verified user) may land first: it tries again, a few
 * times, while the same account is still signed in.
 */
async function signOutAccount(record: AuthState | null): Promise<boolean> {
  if (record?.state !== "signed-in") return false;
  const epoch = epochOf(record);
  let current: AuthState | null = record;
  for (let tries = 0; tries < 3; tries++) {
    if (current?.state !== "signed-in" || epochOf(current) !== epoch)
      return false;
    const result = await transition(current.rev, {
      state: "signed-out",
      cause: "signed-out",
    });
    if (result.ok) return true;
    current = result.current;
  }
  return false;
}

/**
 * An older build's tab signed out after this record's sign-in while no tab of
 * this build was open to hear it: its broadcast is still stored.
 */
function signedOutByOlderBuild(record: AuthState | null): record is AuthState {
  if (record?.state !== "signed-in" || !record.at) return false;
  try {
    const stored = localStorage.getItem(LEGACY_LOGOUT_BROADCAST_KEY);
    if (!stored || stored.endsWith(BROADCAST_TAG)) return false;
    const sent = Number(stored);
    return Number.isFinite(sent) && sent >= record.at;
  } catch {
    return false;
  }
}

/**
 * Older builds read these slots. They adopt a new value as the session, and
 * they take a removal without a sign-out broadcast first as a dead token,
 * which sends them to mint a new session from the cookie. So while the record
 * is signed in, every slot holds its token. Once it leaves signed-in, the
 * broadcast goes out before the slots go. A rollback finds a slot that still
 * matches; users without one, and without a usable cookie, must sign in again.
 */
function reconcileLegacyTokens() {
  const record = readAuthState();
  // A record this tab can't trust (unreadable, or older than one it saw)
  // says nothing about the session: leave the older tabs as they are.
  if (authStorageUnavailable()) return;
  const live = record?.state === "signed-in" ? record.token : undefined;
  try {
    const stale = legacyKeys().filter(
      (key) => localStorage.getItem(key) !== live,
    );
    if (!stale.length) return;
    // A broadcast that can't be written leaves the slots in place: older tabs
    // then keep a token the record no longer holds, which is safer than
    // reading a silent removal as a dead token and minting.
    if (!live)
      localStorage.setItem(
        LEGACY_LOGOUT_BROADCAST_KEY,
        `${Date.now()}${BROADCAST_TAG}`,
      );
    for (const key of stale)
      if (live) localStorage.setItem(key, live);
      else localStorage.removeItem(key);
  } catch {}
}

/**
 * Keeps older builds' tabs in step with the record, until the returned stop.
 * `heard`: older builds' sign-outs that arrived before this module started.
 */
export function startLegacyCompat(heard: StorageEvent[] = []): () => void {
  const stop = subscribeAuthState(reconcileLegacyTokens);
  window.addEventListener("storage", followLegacySignOut);
  const record = readAuthState();
  const token = record ? null : legacyToken();
  const storedSignOut = signedOutByOlderBuild(record);
  // The sign-out's write reconciles the slots as it lands.
  if (storedSignOut) void followOlderBuildSignOut(record);
  else if (token)
    void transition(
      0,
      { state: "signed-in", token },
      { legacyAdoption: true },
    ).then(reconcileLegacyTokens);
  else reconcileLegacyTokens();
  // The stored broadcast is the latest sign-out: following it answers the
  // ones heard before. Otherwise the latest heard one is enough.
  const latest = heard.at(-1);
  if (!storedSignOut && latest) followLegacySignOut(latest);
  return () => {
    stop();
    window.removeEventListener("storage", followLegacySignOut);
  };
}
