export const AUTH_STORAGE_KEY = "yap:auth";

export type AuthState = {
  rev: number;
  nonce: string;
  state: "signed-in" | "signing-out" | "signed-out";
  token?: string;
  userId?: string;
  expiresAt?: number;
  attempt?: { rev: number; startedAt: number; state?: string };
  /**
   * Why it left signed-in. Only "signed-out" (a person signed out in this
   * browser) clears every tab; see SignedOutCause.
   */
  cause?: "elsewhere" | "signed-out" | "expired" | "ended";
  /** The account generation: kept only while one account stays signed in. */
  epoch?: number;
  /** When this generation's sign-in was accepted (ms since the epoch). */
  at?: number;
};

type NextState = Omit<AuthState, "rev" | "nonce" | "epoch" | "at">;
type TransitionResult =
  | { ok: true; current: AuthState }
  | { ok: false; current: AuthState | null };

const listeners = new Set<() => void>();
let serialized: string | null = null;
let snapshot: AuthState | null = null;
let unavailable = false;
let controller = new AbortController();

export function epochOf(record: AuthState) {
  return record.epoch ?? record.rev;
}

// Only a signed-in change that keeps the account carries its epoch:
// recording an attempt, a verified user id or a renewed expiry, or a new
// bearer the server confirmed for the same user. Any other change, including
// a sign-out followed by the same user signing in, starts a new one.
function keepsAccount(
  current: AuthState | null,
  next: NextState,
): current is AuthState {
  if (current?.state !== "signed-in" || next.state !== "signed-in")
    return false;
  if (current.token === next.token)
    return !current.userId || current.userId === next.userId;
  return !!current.userId && current.userId === next.userId;
}

// Epochs compare across every write this tab missed, not just the last one.
function sameAccount(previous: AuthState | null, next: AuthState) {
  return !!previous && epochOf(previous) === epochOf(next);
}

/**
 * The bearers this tab handed out while no record existed: an older build's,
 * read from its slot (desktop-auth.ts), or none.
 */
const legacyBearers = new Set<string | null>();

/** desktop-auth.ts hands out `token` while no record exists. */
export function noteLegacyBearer(token: string | null) {
  if (snapshot === null && !unavailable) legacyBearers.add(token);
}

// The first record takes over the one older build's bearer this tab was
// already using: the same bearer is the same account, so the work started
// with it goes on. Any other bearer, or more than one, starts a new account.
function takesOverLegacyBearer(previous: AuthState | null, next: AuthState) {
  return (
    previous === null &&
    next.state === "signed-in" &&
    legacyBearers.size === 1 &&
    legacyBearers.has(next.token ?? null)
  );
}

function publish(value: string, record: AuthState) {
  const previous = snapshot;
  serialized = value;
  snapshot = record;
  watchSignOut(record);
  const kept =
    sameAccount(previous, record) || takesOverLegacyBearer(previous, record);
  legacyBearers.clear();
  if (kept) notify();
  else invalidateAccount();
}

/** How long any tab lets a sign-out run before it finishes it itself. */
export const SIGN_OUT_DEADLINE_MS = 12_000;
const SIGN_OUT_RETRY_MS = 1_000;
let signOutDeadline: ReturnType<typeof setTimeout> | undefined;
let watchedSignOut: string | undefined;

// Every tab that sees a sign-out start gives it a deadline, so a hung network
// or a closed owner tab can't leave sign-ins refused until a reload. Ending it
// aborts the owner's account signal, and with it the sign-out's requests.
function watchSignOut(record: AuthState, after = SIGN_OUT_DEADLINE_MS) {
  if (record.state === "signing-out" && watchedSignOut === record.nonce) return;
  clearTimeout(signOutDeadline);
  watchedSignOut = undefined;
  if (record.state !== "signing-out") return;
  watchedSignOut = record.nonce;
  signOutDeadline = setTimeout(() => {
    if (readAuthState()?.nonce !== record.nonce) return;
    void transition(record.rev, {
      state: "signed-out",
      cause: "signed-out",
    }).then(() => {
      // A write that lost the lock wait leaves the sign-out past its
      // deadline: try again shortly rather than let it hang.
      if (readAuthState()?.nonce !== record.nonce) return;
      watchedSignOut = undefined;
      watchSignOut(record, SIGN_OUT_RETRY_MS);
    });
  }, after);
}

function notify() {
  for (const listener of listeners) listener();
}

function invalidateAccount() {
  legacyBearers.clear();
  const previous = controller;
  controller = new AbortController();
  previous.abort();
  notify();
}

function failClosed() {
  if (unavailable) return;
  unavailable = true;
  invalidateAccount();
}

export function readAuthState(): AuthState | null {
  if (unavailable || typeof window === "undefined") return null;
  try {
    const stored = localStorage.getItem(AUTH_STORAGE_KEY);
    if (stored === serialized) return snapshot;
    if (!stored) {
      failClosed();
      return null;
    }
    const record = JSON.parse(stored) as AuthState;
    if (
      !Number.isSafeInteger(record?.rev) ||
      record.rev < 1 ||
      (snapshot !== null && record.rev <= snapshot.rev) ||
      !record.nonce ||
      (record.state !== "signed-in" &&
        record.state !== "signing-out" &&
        record.state !== "signed-out") ||
      (record.state === "signed-in" && !record.token)
    ) {
      failClosed();
      return null;
    }
    publish(stored, record);
    return record;
  } catch {
    failClosed();
    return null;
  }
}

export function authStorageUnavailable(): boolean {
  readAuthState();
  return unavailable;
}

export function accountSignal(): AbortSignal {
  readAuthState();
  return controller.signal;
}

export function accountIsCurrent(signal: AbortSignal): boolean {
  return accountSignal() === signal && !signal.aborted && !unavailable;
}

export function subscribeAuthState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How a signed-in write came about. */
export type SignInWrite = {
  /**
   * A person signed in (an explicit sign-in, a returned exchange, a password):
   * the sign-in time starts again even for the same account.
   */
  signIn?: boolean;
  /**
   * An older build's bearer taken over while no record exists: the slot holds
   * only the bearer, so the write can't name its user. Nothing of this build
   * is signed in yet, so no view or call can be holding another account.
   * Checked against the record under the lock, not the caller's revision.
   */
  legacyAdoption?: boolean;
};

/**
 * Every signed-in record names its account, so a view can always tell whose it
 * is. An unnamed write may only take over an older build's bearer while no
 * record exists, or keep the bearer an unnamed record already holds (an
 * attempt recorded over it).
 */
function namesItsAccount(
  current: AuthState | null,
  next: NextState,
  how: SignInWrite,
) {
  if (next.state !== "signed-in") return true;
  if (!next.userId)
    return current === null
      ? !!how.legacyAdoption
      : current.state === "signed-in" &&
          !current.userId &&
          current.token === next.token;
  // One bearer is one account: the same bearer named as another is refused.
  return !(
    current?.userId &&
    current.token === next.token &&
    current.userId !== next.userId
  );
}

export async function transition(
  expectedRev: number,
  next: NextState,
  how: SignInWrite = {},
): Promise<TransitionResult> {
  const rejected = (): TransitionResult => ({
    ok: false,
    current: readAuthState(),
  });
  // A credential is a non-blank string; a signed-in record always has one.
  const token: unknown = next.token;
  if (
    token === undefined
      ? next.state === "signed-in"
      : typeof token !== "string" || !token.trim()
  )
    return rejected();
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  const waiting = new AbortController();
  function commit(retry = false): TransitionResult {
    const current = readAuthState();
    if (
      unavailable ||
      waiting.signal.aborted ||
      (current?.rev ?? 0) !== expectedRev
    ) {
      return { ok: false, current };
    }
    if (!namesItsAccount(current, next, how)) return { ok: false, current };
    try {
      const prior = serialized;
      const kept = keepsAccount(current, next);
      const record: AuthState = {
        ...next,
        rev: expectedRev + 1,
        nonce: crypto.randomUUID(),
        epoch: kept ? epochOf(current) : expectedRev + 1,
      };
      if (next.state === "signed-in")
        record.at = (kept && !how.signIn && current.at) || Date.now();
      const value = JSON.stringify(record);
      localStorage.setItem(AUTH_STORAGE_KEY, value);
      const stored = localStorage.getItem(AUTH_STORAGE_KEY);
      if (stored !== value) {
        if (retry && stored === prior) return commit();
        const winner = readAuthState();
        failClosed();
        return { ok: false, current: winner };
      }
      if (serialized !== value) publish(value, record);
      return { ok: true, current: record };
    } catch {
      failClosed();
      return { ok: false, current: null };
    }
  }

  if (!locks) return commit(true);
  const deadline = setTimeout(() => waiting.abort(), 3_000);
  try {
    return await locks.request(
      AUTH_STORAGE_KEY,
      { mode: "exclusive", signal: waiting.signal },
      () => commit(),
    );
  } catch {
    return rejected();
  } finally {
    clearTimeout(deadline);
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (
      (event.key === AUTH_STORAGE_KEY || event.key === null) &&
      event.storageArea === localStorage
    ) {
      readAuthState();
    }
  });
  const initial = readAuthState();
  if (initial?.state === "signing-out") {
    void transition(initial.rev, { state: "signed-out", cause: "signed-out" });
  }
}

export function resetAuthStateForTests() {
  clearTimeout(signOutDeadline);
  watchedSignOut = undefined;
  snapshot = null;
  serialized = null;
  unavailable = false;
  legacyBearers.clear();
  controller = new AbortController();
}
