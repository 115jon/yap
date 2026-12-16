import {
  accountIsCurrent,
  accountSignal,
  readAuthState,
} from "@/lib/auth-state";
import { UnverifiedSessionError } from "@/lib/auth-verdict";
import { recoverAppSession } from "@/lib/app-session-recovery";
import { getStoredKovaAuthSessionToken } from "@/lib/desktop-auth";
import { getApiBaseUrl } from "@/lib/platform";
import { buildSocketTicketProtocols } from "@/lib/voice/socket-ticket";

// The chat socket's ticket (/api/gateway, audience "global"). The call
// sockets (room, voice) are admitted by /api/voice/admission instead, one
// request per join: see voice-admission-client.ts.

export type SocketTicketRequest = { audience: "global" };

/** A refused ticket request; `status` 401 means the session is gone. */
export class SocketTicketError extends Error {
  constructor(readonly status: number) {
    super(`Socket ticket request failed (${status})`);
    this.name = "SocketTicketError";
  }
}

function postSocketTicket(
  request: SocketTicketRequest,
  token: string | null,
  signal?: AbortSignal,
): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(`${getApiBaseUrl()}/api/voice/socket-ticket`, {
    method: "POST",
    credentials: "include",
    headers,
    body: JSON.stringify(request),
    signal,
  });
}

/**
 * One ticket. A 401 asks Kova for a fresh app token (shared with every other
 * refused call, see app-session-recovery) and tries once more with it, so a
 * token revoked server-side costs the socket one round trip, not its
 * "signed out" state. A 401 that survives that is the caller's to count.
 */
async function requestSocketTicket(
  request: SocketTicketRequest,
  signal?: AbortSignal,
): Promise<string> {
  let owner = accountSignal();
  const token = getStoredKovaAuthSessionToken();
  const userId = readAuthState()?.userId;
  const state = readAuthState()?.state;
  if (state === "signing-out" || state === "signed-out")
    throw new SocketTicketError(401);
  if (!accountIsCurrent(owner)) throw new UnverifiedSessionError();
  let response = await postSocketTicket(request, token, signal);

  if (!accountIsCurrent(owner)) throw new UnverifiedSessionError();
  if (response.status === 401) {
    const freshToken = await recoverAppSession(token);
    const current = readAuthState();
    if (
      freshToken &&
      freshToken !== token &&
      userId &&
      current?.userId === userId &&
      current.token === freshToken
    ) {
      owner = accountSignal();
      response = await postSocketTicket(request, freshToken, signal);
    } else if (current?.state !== "signed-out") {
      throw new UnverifiedSessionError();
    }
  }

  if (response.status === 401 && readAuthState()?.state !== "signed-out")
    throw new UnverifiedSessionError();
  if (!accountIsCurrent(owner) && readAuthState()?.state !== "signed-out")
    throw new UnverifiedSessionError();
  if (!response.ok) {
    throw new SocketTicketError(response.status);
  }

  const data = (await response.json()) as { ticket?: unknown };
  if (typeof data.ticket !== "string" || data.ticket.length === 0) {
    throw new Error("Socket ticket response was invalid");
  }
  if (!accountIsCurrent(owner)) throw new UnverifiedSessionError();
  return data.ticket;
}

/** `signal` is RealtimeSocket's: it aborts when the attempt is dropped. */
export async function fetchSocketProtocols(
  request: SocketTicketRequest,
  signal?: AbortSignal,
): Promise<string[]> {
  return buildSocketTicketProtocols(await requestSocketTicket(request, signal));
}
