import {
  KOVA_AUTH_PUBLISHABLE_KEY,
  getKovaAuthUrl,
} from "@/lib/kova-auth-config";
import {
  accountIsCurrent,
  accountSignal,
  readAuthState,
  transition,
  type AuthState,
} from "@/lib/auth-state";
import { withAuthDeadline } from "@/lib/auth-deadline";
import { authVerdict } from "@/lib/auth-verdict";
import { SESSION_RECOVERY_COOLDOWN_MS } from "@/lib/app-session-recovery";
import {
  isAuthCodeExchangePending,
  whenAuthCodeExchangeSettles,
} from "@/lib/auth-exchange-status";

let mint:
  | { rev: number; result: Promise<string | null>; at: number; token?: string }
  | undefined;

function matches(rev: number) {
  return (readAuthState()?.rev ?? 0) === rev;
}

function readExpiry(value: string | number | null | undefined) {
  const time = typeof value === "string" ? Date.parse(value) : value;
  return time !== undefined && Number.isFinite(time) ? time : undefined;
}

/** The auth service's answer, with a 403, for an app it has suspended. */
export const APP_SUSPENDED_ERROR = "Application suspended";

type SessionPayload = {
  sessionToken?: string;
  userId?: string;
  expiresAt?: string | number | null;
  error?: string;
};

async function finishTerminal(record: AuthState | null, elsewhere: boolean) {
  await transition(record?.rev ?? 0, {
    state: "signed-out",
    cause: elsewhere
      ? "elsewhere"
      : record?.expiresAt && record.expiresAt <= Date.now()
        ? "expired"
        : "signed-out",
  });
  return null;
}

async function mintOwned(
  rev: number,
  bearer: string | null,
  unverified: (rev: number, suspended?: boolean) => void,
  verified: (rev: number) => void,
) {
  const record = readAuthState();
  const owner = accountSignal();
  if (!matches(rev) || (record && record.state !== "signed-in")) return null;
  if (isAuthCodeExchangePending()) {
    await whenAuthCodeExchangeSettles();
    return null;
  }

  const pk = KOVA_AUTH_PUBLISHABLE_KEY;
  try {
    if (!pk) throw new Error("Missing auth configuration");
    const { status, data } = await withAuthDeadline(
      8_000,
      async (signal) => {
        const response = await fetch(
          `${getKovaAuthUrl()}/api/pub/apps/${encodeURIComponent(pk)}/session-token`,
          {
            method: "POST",
            credentials: "include",
            headers: { "X-Publishable-Key": pk },
            signal,
          },
        );
        return {
          status: response.status,
          data: (await response
            .json()
            .catch(() => null)) as SessionPayload | null,
        };
      },
      owner,
    );
    if (!accountIsCurrent(owner)) return null;
    // A suspended app: asking again before a reload or a new sign-in won't
    // change it. Any other refusal is just unverified.
    if (status === 403 && data?.error === APP_SUSPENDED_ERROR) {
      unverified(rev, true);
      return null;
    }
    const verdict = authVerdict(status, "session");
    if (verdict === "terminal")
      return finishTerminal(record, data?.error === "app_session_revoked");

    // The mint names the account and the session's expiry. An answer missing
    // either can't be trusted, so the session stays unverified. A different
    // user starts a new account generation (transition aborts the old one).
    const token = data?.sessionToken?.trim() ? data.sessionToken : undefined;
    const userId = typeof data?.userId === "string" ? data.userId : undefined;
    const expiresAt = readExpiry(data?.expiresAt);
    if (verdict !== "ok" || !token || !userId || !expiresAt) {
      unverified(rev);
      return null;
    }
    if (
      token === bearer &&
      record?.userId === userId &&
      record.expiresAt === expiresAt
    ) {
      verified(rev);
      return null;
    }
    const result = await transition(rev, {
      state: "signed-in",
      token,
      userId,
      expiresAt,
      // A sign-in sent out from this account still returns to it.
      attempt: record?.userId === userId ? record.attempt : undefined,
    });
    return result.ok &&
      token !== bearer &&
      readAuthState()?.nonce === result.current.nonce
      ? token
      : null;
  } catch {
    if (accountIsCurrent(owner)) unverified(rev);
    return null;
  }
}

export function requestRecovery(
  rev: number,
  bearer: string | null,
  unverified: (rev: number, suspended?: boolean) => void,
  verified: (rev: number) => void,
): Promise<string | null> {
  if (!matches(rev)) return Promise.resolve(null);
  if (mint && Date.now() - mint.at < SESSION_RECOVERY_COOLDOWN_MS) {
    if (mint.rev === rev) return mint.result;
    // The bearer this mint produced was refused too: wait out the cooldown.
    if (bearer && mint.token === bearer) {
      unverified(rev);
      return Promise.resolve(null);
    }
  }

  const locks = navigator.locks;
  const waiting = new AbortController();
  const timer = locks ? setTimeout(() => waiting.abort(), 4_000) : undefined;
  const result = locks
    ? locks
        .request("yap:auth-recovery", { signal: waiting.signal }, () => {
          clearTimeout(timer);
          return waiting.signal.aborted
            ? null
            : mintOwned(rev, bearer, unverified, verified);
        })
        .then((token) => token)
        .catch(() => {
          unverified(rev);
          return null;
        })
        .finally(() => clearTimeout(timer))
    : mintOwned(rev, bearer, unverified, verified);
  const entry: NonNullable<typeof mint> = { rev, result, at: Date.now() };
  mint = entry;
  void result.then((token) => {
    if (token) entry.token = token;
  });
  return result;
}

export function resetSessionRequestsForTests() {
  mint = undefined;
}
