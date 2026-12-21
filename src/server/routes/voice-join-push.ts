// /api/push/voice-join on the Effect edge: the words of a voice-join push,
// which the phone fetches for a push that carries ids only (push.service.ts).
// The route file only wires this handler.

import { Effect, type Layer } from "effect";

import { apiError, apiSuccess } from "@/lib/api-helpers";
import { VOICE_JOIN_PUSH_IDS } from "@/lib/voice-join-push";
import { Database, WorkerEnv } from "@/server/bindings";
import { runRoute, type RouteServices } from "@/server/edge";
import { signedInUserId } from "@/server/kova-auth";
import { voiceJoinPushText } from "@/services/push.service";

/** Channel and user ids are UUIDs or Kova ids. */
const ID = /^[\w:.-]{1,128}$/;
/** The most a `count` can say; anything above is a malformed request. */
const COUNT_MAX = 10_000;

/**
 * GET /api/push/voice-join?channel=<id>&users=<id>,<id>,<id>[&count=<n>]: the
 * title, text and first joiner's avatar of one voice-join push. `users` is
 * the push's `userIds` and `count` its `count` (default: the ids named).
 * 204 with no body when the device should draw nothing (the caller is in the
 * channel, on Do Not Disturb, muted it, has the setting off, cannot see it,
 * or is blocked from every joiner), so the answer says nothing about which.
 * A database failure is a 500, never this 204.
 */
const voiceJoinText = Effect.fn("push.voiceJoinText")(function* (
  request: Request,
) {
  const userId = yield* signedInUserId(request);
  const url = new URL(request.url);
  const channelId = url.searchParams.get("channel") ?? "";
  const joinerIds = [
    ...new Set(
      (url.searchParams.get("users") ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
  const rawCount = url.searchParams.get("count");
  const count = rawCount === null ? joinerIds.length : Number(rawCount);
  if (
    !ID.test(channelId) ||
    joinerIds.length === 0 ||
    joinerIds.length > VOICE_JOIN_PUSH_IDS ||
    !joinerIds.every((id) => ID.test(id)) ||
    !Number.isInteger(count) ||
    count < joinerIds.length ||
    count > COUNT_MAX
  ) {
    return apiError(
      "Invalid voice join request",
      400,
      "INVALID_VOICE_JOIN",
      request,
    );
  }

  const db = yield* Database;
  const env = yield* WorkerEnv;
  // Who is in a voice channel is the global gateway's mirrored roster. If it
  // cannot answer, assume the caller is not in it: the push is then drawn,
  // which is the lesser harm.
  const inChannel = yield* Effect.promise(async () => {
    try {
      const gateway = env.MEETING_ROOM.get(
        env.MEETING_ROOM.idFromName("global-gateway"),
      );
      const response = await gateway.fetch(
        "https://internal/voice-session-check",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ user_id: userId, channel_id: channelId }),
        },
      );
      if (!response.ok) return false;
      const body = (await response.json()) as { connected?: boolean };
      return body.connected === true;
    } catch {
      return false;
    }
  });

  const text = yield* Effect.promise(() =>
    voiceJoinPushText(db, userId, channelId, joinerIds, count, inChannel),
  );
  if (!text) {
    return new Response(null, {
      status: 204,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const response = apiSuccess(text, 200, request);
  response.headers.set("Cache-Control", "no-store");
  return response;
});

/** The handler, on the given services (the live ones by default). */
export function voiceJoinPushRoutes(services?: Layer.Layer<RouteServices>) {
  return {
    GET: ({ request }: { request: Request }) =>
      runRoute("push.voiceJoinText", request, voiceJoinText(request), services),
  };
}
