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
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { SESSION_RECOVERY_COOLDOWN_MS } from "@/lib/app-session-recovery";
import {
  isAuthCodeExchangePending,
  whenAuthCodeExchangeSettles,
} from "@/lib/auth-code-exchange";
import { apiUrl } from "@/lib/platform";

let mint:
  | { rev: number; result: Promise<string | null>; at: number; token?: string }
  | undefined;
let probe: { rev: number; result: Promise<string | null> } | undefined;

function matches(rev: number) {
  return (readAuthState()?.rev ?? 0) === rev;
}

function readExpiry(value: string | number | undefined) {
  const time = typeof value === "string" ? Date.parse(value) : value;
  return time !== undefined && Number.isFinite(time) ? time : undefined;
}

type SessionPayload = {
  sessionToken?: string;
  userId?: string;
  expiresAt?: string | number;
  session?: { expiresAt?: string | number };
  user?: { id?: string };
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
  unverified: (rev: number) => void,
  verified: (rev: number) => void,
) {
  const record = readAuthState();
  const owner = accountSignal();
  if (
    !matches(rev) ||
    record?.state === "signing-out" ||
    (record?.state === "signed-out" && !record.attempt)
  )
    return null;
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
    const verdict = authVerdict(status, "session");
    if (verdict === "terminal")
      return finishTerminal(record, data?.error === "app_session_revoked");

    const token = data?.sessionToken;
    const userId = data?.userId ?? data?.user?.id;
    if (
      verdict !== "ok" ||
      !token ||
      (bearer && (!userId || (!!record?.userId && record.userId !== userId)))
    ) {
      unverified(rev);
      return null;
    }
    if (token === bearer) {
      verified(rev);
      return null;
    }
    const result = await transition(rev, {
      state: "signed-in",
      token,
      userId,
      expiresAt: readExpiry(data?.expiresAt ?? data?.session?.expiresAt),
    });
    return result.ok && readAuthState()?.nonce === result.current.nonce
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
  unverified: (rev: number) => void,
  verified: (rev: number) => void,
): Promise<string | null> {
  if (!matches(rev)) return Promise.resolve(null);
  if (probe?.rev === rev) return probe.result.then(() => null);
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

export function probeExpiry(
  record: AuthState,
  unverified: (rev: number) => void,
  verified: (rev: number) => void,
): Promise<string | null> {
  if (!matches(record.rev)) return Promise.resolve(null);
  if (probe?.rev === record.rev) return probe.result;
  const owner = accountSignal();
  const result = withAuthDeadline(
    8_000,
    async (signal) => {
      const response = await fetch(apiUrl("/api/auth/get-session"), {
        credentials: "include",
        headers: { Authorization: `Bearer ${record.token}` },
        signal,
      });
      const verdict = authVerdict(response.status, "session");
      if (!accountIsCurrent(owner)) return null;
      if (verdict === "terminal") return finishTerminal(record, false);
      if (verdict === "ok") {
        const data = (await response.json()) as SessionPayload;
        if (!accountIsCurrent(owner)) return null;
        const userId = data.userId ?? data.user?.id;
        const expiresAt = readExpiry(data.expiresAt ?? data.session?.expiresAt);
        if (userId && (!record.userId || record.userId === userId)) {
          if (expiresAt && expiresAt > Date.now()) {
            await transition(record.rev, {
              state: "signed-in",
              token: record.token,
              userId,
              expiresAt,
            });
          }
          verified(record.rev);
          return getStoredKovaAuthSessionToken();
        }
      }
      unverified(record.rev);
      return null;
    },
    owner,
  )
    .catch(() => {
      if (accountIsCurrent(owner)) unverified(record.rev);
      return null;
    })
    .finally(() => {
      if (probe?.result === result) probe = undefined;
    });
  probe = { rev: record.rev, result };
  return result;
}

export function resetSessionRequestsForTests() {
  probe = undefined;
  mint = undefined;
}
