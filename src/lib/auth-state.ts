export const AUTH_STORAGE_KEY = "yap:auth";

export type AuthState = {
  rev: number;
  nonce: string;
  state: "signed-in" | "signing-out" | "signed-out";
  token?: string;
  userId?: string;
  expiresAt?: number;
  attempt?: { rev: number; startedAt: number; state?: string };
  cause?: "elsewhere" | "signed-out" | "expired";
};

type NextState = Omit<AuthState, "rev" | "nonce">;
type TransitionResult =
  | { ok: true; current: AuthState }
  | { ok: false; current: AuthState | null };

const listeners = new Set<() => void>();
let serialized: string | null = null;
let snapshot: AuthState | null = null;
let unavailable = false;
let controller = new AbortController();

// Recording an attempt, a verified user id or a renewed expiry keeps the
// account, and so does a new bearer the server confirmed for the same user.
// A new state, an unconfirmed bearer or a different user replaces it.
function sameAccount(previous: AuthState | null, next: AuthState) {
  if (!previous || previous.state !== next.state) return false;
  if (previous.token === next.token) {
    return !previous.userId || previous.userId === next.userId;
  }
  return !!previous.userId && previous.userId === next.userId;
}

function publish(value: string, record: AuthState) {
  const previous = snapshot;
  serialized = value;
  snapshot = record;
  if (sameAccount(previous, record)) notify();
  else invalidateAccount();
}

function notify() {
  for (const listener of listeners) listener();
}

function invalidateAccount() {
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

export async function transition(
  expectedRev: number,
  next: NextState,
): Promise<TransitionResult> {
  const rejected = (): TransitionResult => ({
    ok: false,
    current: readAuthState(),
  });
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
    try {
      const prior = serialized;
      const record: AuthState = {
        ...next,
        rev: expectedRev + 1,
        nonce: crypto.randomUUID(),
      };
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
  snapshot = null;
  serialized = null;
  unavailable = false;
  controller = new AbortController();
}
