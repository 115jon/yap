import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { stageDomain, ZONE } from "./stages.ts";
import {
  COMPATIBILITY,
  OBSERVABILITY,
  REALTIME_ALLOWED_ORIGINS,
  type YapWorker,
} from "./worker.ts";

type Web = Effect.Success<ReturnType<typeof YapWorker>>["web"];

/**
 * The realtime gateway: a small Worker (gateway/worker.ts) that takes the
 * WebSocket upgrades under `/api/rt` and hands them to the Yap Worker's
 * Durable Objects, so a cold start loads a few KiB instead of the whole app.
 *
 * It adds resources and changes none: the Yap Worker, its objects and their
 * migrations are untouched. The objects are bound by script name, so this
 * Worker has no classes and no migrations of its own.
 *
 * The route sits on the stage's custom domain, next to the Yap Worker's own
 * paths, which stay the fallback: nothing outside `/api/rt/*` reaches it. A
 * stage without a custom domain has no origin for the route, so it gets no
 * gateway.
 *
 * `REALTIME_TICKET_SECRET` is bound when its value is set in the deploy
 * environment, as for the Yap Worker (see SECRET_NAMES in worker.ts); it must
 * be the same value, since the gateway checks the tickets the Yap Worker
 * issues.
 */
export const YapGateway = (web: Web) =>
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    const domain = stageDomain(stage);
    if (!domain) return undefined;

    const ticketSecret = yield* Config.option(
      Config.Redacted("REALTIME_TICKET_SECRET"),
    ).pipe(Effect.orDie);

    return yield* Cloudflare.Worker("Gateway", {
      main: "gateway/worker.ts",
      compatibility: { date: COMPATIBILITY.date },
      env: {
        REALTIME_ALLOWED_ORIGINS,
        ...(Option.isSome(ticketSecret)
          ? { REALTIME_TICKET_SECRET: ticketSecret.value }
          : {}),
        MEETING_ROOM: Cloudflare.DurableObject("MeetingRoom", {
          className: "RootMeetingRoom",
          scriptName: web.workerName,
        }),
        VOICE_ROOM: Cloudflare.DurableObject("VoiceRoom", {
          className: "RootVoiceRoom",
          scriptName: web.workerName,
        }),
      },
      routes: [{ pattern: `${domain}/api/rt/*`, zoneName: ZONE }],
      observability: OBSERVABILITY,
      workersDev: false,
    });
  });
