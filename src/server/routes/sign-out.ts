// POST /api/auth/sign-out — this device is signing out. Clients call it just
// before they sign out of Kova, so Yap stops answering for the session at
// once instead of from its session cache for up to a minute more.
//
// A bearer token is required, the cookie alone is not enough: a bearer header
// cannot be attached by another site's page, so a cross-site request cannot
// sign a visitor out here. (Every client sends one.) Then the caller's own
// session is looked up from that bearer, and:
//   - its cached identity is dropped, under the credentials as sent and under
//     the bearer alone (the two keys `authenticate` fills);
//   - its session id gets a revocation marker, which also refuses any app JWT
//     of that session (server/kova-jwt) and the entries other isolates and
//     colos still hold. A marker that could not be written is a 503: the
//     session would otherwise stay usable here, and the client may retry.
// Best effort on the client's side: it signs out whether or not this answers.
// A session that is already gone, or a call without a bearer, is a 401, which
// a client ignores.

import { Effect, type Layer } from "effect";

import { apiError, apiSuccess } from "@/lib/api-helpers";
import { logger } from "@/lib/logger";
import { WorkerEnv } from "@/server/bindings";
import { runRoute, type RouteServices } from "@/server/edge";
import { Unauthenticated } from "@/server/errors";
import {
  appSessionCredentials,
  authenticate,
  type Credentials,
} from "@/server/kova-auth";
import {
  evictCredentials,
  liveSessionCache,
} from "@/server/kova-session-cache";
import { closeSignedOutSockets } from "@/services/user-sockets.service";

const signOut = Effect.fn("auth.signOut")(function* (request: Request) {
  const credentials: Credentials = {
    authorization: request.headers.get("authorization"),
    cookie: request.headers.get("cookie"),
  };
  if (!credentials.authorization?.startsWith("Bearer ")) {
    return yield* new Unauthenticated();
  }
  // Not `signedInIdentity`: a suspended account, or one waiting for deletion,
  // must still be able to sign out.
  const identity = yield* authenticate(appSessionCredentials(request));

  const recorded = yield* Effect.promise(async () => {
    await evictCredentials(credentials);
    await evictCredentials(appSessionCredentials(request));
    if (!identity.session.id) return true;
    try {
      await liveSessionCache().revokeSession(identity.session.id);
      return true;
    } catch (error) {
      logger.error("Revocation marker not written", { error });
      return false;
    }
  });
  if (!recorded) {
    return apiError("Could not record the sign-out", 503, undefined, request);
  }

  // The session's chat sockets close now: this browser's other tabs (they
  // share the token) and any socket the client left open go signed out at
  // once instead of at their next refused call. Best effort.
  const sessionId = identity.session.id;
  if (sessionId) {
    const env = yield* WorkerEnv;
    yield* Effect.promise(() =>
      closeSignedOutSockets(env.MEETING_ROOM, identity.user.id, {
        sessionId,
      }).catch(() => null),
    );
  }

  return apiSuccess({ signedOut: true }, 200, request);
});

/** The handlers, on the given services (the live ones by default). */
export function signOutRoutes(services?: Layer.Layer<RouteServices>) {
  return {
    POST: ({ request }: { request: Request }) =>
      runRoute("auth.sign-out", request, signOut(request), services),
  };
}
