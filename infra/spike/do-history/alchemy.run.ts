// Adopts the wrangler-deployed `yap-spike` copy (wrangler.main.toml), the
// same way the production stack will adopt `ralph-meet`.
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "YapSpikeDoHistory",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* Cloudflare.Worker("YapSpike", {
      name: "yap-spike",
      main: "./probe.ts",
      compatibility: { date: "2026-02-28" },
      workersDev: true,
      env: {
        MEETING_ROOM: Cloudflare.DurableObject("MeetingRoom", {
          className: "RootMeetingRoom",
        }),
        VOICE_ROOM: Cloudflare.DurableObject("VoiceRoom", {
          className: "RootVoiceRoom",
        }),
        RATE_LIMITER: Cloudflare.DurableObject("RateLimiter", {
          className: "RootRateLimiterDO",
        }),
      },
    }).pipe(adopt(true));
    return { url: worker.url };
  }),
);
