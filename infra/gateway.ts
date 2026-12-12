import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

import { stageDomain, ZONE } from "./stages.ts";
import {
  COMPATIBILITY,
  OBSERVABILITY,
  REALTIME_ALLOWED_ORIGINS,
} from "./worker.ts";

/** The gateway has a stack of its own (gateway.run.ts), with one stage. */
export const GATEWAY_STACK = "YapGateway";
export const GATEWAY_STAGE = "prod";

/**
 * The production app Worker, whose Durable Objects the gateway binds by
 * script name. It is deployed outside this stack, so it is named here.
 */
export const PROD_APP_WORKER = "ralph-meet";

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
 * It is its own stack so that one state owns it: the app stack never
 * creates a second gateway.
 *
 * `REALTIME_TICKET_SECRET` must be set in the deploy environment for every
 * stage that gets a gateway, and be the same value as the Yap Worker's, since
 * the gateway checks the tickets the Yap Worker issues.
 */
export const YapGateway = (appWorkerName: string) =>
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    const domain = stageDomain(stage);
    if (!domain) return undefined;

    // Required: a gateway without the secret would answer 401 to every
    // upgrade, so a missing value fails the plan instead.
    const ticketSecret = yield* Config.Redacted("REALTIME_TICKET_SECRET").pipe(
      Effect.orDie,
    );

    return yield* Cloudflare.Worker("Gateway", {
      main: "gateway/worker.ts",
      compatibility: { date: COMPATIBILITY.date },
      env: {
        REALTIME_ALLOWED_ORIGINS,
        REALTIME_TICKET_SECRET: ticketSecret,
        MEETING_ROOM: Cloudflare.DurableObject("MeetingRoom", {
          className: "RootMeetingRoom",
          scriptName: appWorkerName,
        }),
        VOICE_ROOM: Cloudflare.DurableObject("VoiceRoom", {
          className: "RootVoiceRoom",
          scriptName: appWorkerName,
        }),
      },
      routes: [{ pattern: `${domain}/api/rt/*`, zoneName: ZONE }],
      observability: OBSERVABILITY,
      workersDev: false,
    });
  });
