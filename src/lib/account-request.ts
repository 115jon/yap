import { recoverAppSession } from "@/lib/app-session-recovery";
import { withAuthDeadline } from "@/lib/auth-deadline";
import {
  accountIsCurrent,
  accountSignal,
  readAuthState,
} from "@/lib/auth-state";
import { anySignal } from "@/lib/any-signal";
import { UnverifiedSessionError } from "@/lib/auth-verdict";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";

/** The answer is for the account generation `owner`, still signed in. */
export function assertAccount(owner: AbortSignal): void {
  if (!accountIsCurrent(owner)) throw new UnverifiedSessionError();
}

/**
 * One request sent as the signed-in account, with its bearer, for the voice
 * service's tickets and admissions. Nobody signed in (or signing out):
 * `signedOut()` is thrown and nothing is sent. A 401 asks Kova for a fresh
 * app token (shared with every other refused call, see app-session-recovery)
 * and sends once more only when the same user keeps the session. Any other
 * change, or an answer that lands after one, leaves the session unverified;
 * a record that ended meanwhile leaves the answer to the caller.
 *
 * `deadlineMs` bounds each send and ties it to the account; without it the
 * caller's `signal` alone ends it. Resolves to the response and the account
 * generation it answers for: the caller checks it again after reading it.
 */
export async function sendAsAccount(
  send: (token: string | null, signal?: AbortSignal) => Promise<Response>,
  signedOut: () => Error,
  signal?: AbortSignal,
  deadlineMs?: number,
): Promise<{ response: Response; owner: AbortSignal }> {
  const owner = accountSignal();
  const started = readAuthState();
  if (started?.state === "signing-out" || started?.state === "signed-out")
    throw signedOut();
  assertAccount(owner);
  const token = getStoredKovaAuthSessionToken();
  const attempt = async (bearer: string | null) => {
    if (!deadlineMs) return send(bearer, signal);
    const linked = signal
      ? anySignal([owner, signal])
      : { signal: owner, release: () => {} };
    try {
      return await withAuthDeadline(
        deadlineMs,
        (deadline) => send(bearer, deadline),
        linked.signal,
      );
    } finally {
      linked.release();
    }
  };
  let response = await attempt(token);
  assertAccount(owner);
  if (response.status === 401) {
    const freshToken = await recoverAppSession(token);
    const accepted = readAuthState();
    // Sent again only under the generation it was sent in: a new one, even
    // of the same user (a sign-out and a sign-in again), is not its to replay.
    if (
      freshToken &&
      accountIsCurrent(owner) &&
      started?.userId &&
      accepted?.userId === started.userId &&
      accepted.token === freshToken
    ) {
      response = await attempt(freshToken);
    } else if (accepted?.state !== "signed-out") {
      throw new UnverifiedSessionError();
    }
  }
  if (readAuthState()?.state !== "signed-out") {
    if (response.status === 401) throw new UnverifiedSessionError();
    assertAccount(owner);
  }
  return { response, owner };
}
