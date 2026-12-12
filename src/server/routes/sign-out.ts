// POST /api/auth/sign-out — this device is signing out. Clients call it just
// before they sign out of Kova, so Yap stops answering for the session at
// once instead of from its session cache for up to a minute more.
//
// The caller's own session is looked up (the bearer, else the cookie), then:
//   - its cached identity is dropped, under the credentials as sent and under
//     the bearer alone (the two keys `authenticate` fills);
//   - its session id gets a revocation marker, which also refuses any app JWT
//     of that session (server/kova-jwt) and the entries other isolates and
//     colos still hold.
// Best effort on the client's side: it signs out whether or not this answers.
// A session that is already gone is a 401, which a client ignores.

import { Effect, type Layer } from "effect";

import { apiSuccess } from "@/lib/api-helpers";
import { runRoute, type RouteServices } from "@/server/edge";
import {
  appSessionCredentials,
  authenticate,
  type Credentials,
} from "@/server/kova-auth";
import { evictCredentials, revokeSessionId } from "@/server/kova-session-cache";

const signOut = Effect.fn("auth.signOut")(function* (request: Request) {
  const credentials: Credentials = {
    authorization: request.headers.get("authorization"),
    cookie: request.headers.get("cookie"),
  };
  // Not `signedInIdentity`: a suspended account, or one waiting for deletion,
  // must still be able to sign out.
  const identity = yield* authenticate(appSessionCredentials(request));

  yield* Effect.promise(async () => {
    await evictCredentials(credentials);
    await evictCredentials(appSessionCredentials(request));
    if (identity.session.id) await revokeSessionId(identity.session.id);
  });

  return apiSuccess({ signedOut: true }, 200, request);
});

/** The handlers, on the given services (the live ones by default). */
export function signOutRoutes(services?: Layer.Layer<RouteServices>) {
  return {
    POST: ({ request }: { request: Request }) =>
      runRoute("auth.sign-out", request, signOut(request), services),
  };
}
