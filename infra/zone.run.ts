// Zone-wide settings for the zone that serves Yap.
// Deploy: alchemy deploy -c infra/zone.run.ts --stage prod
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import { YapZone, ZONE_STACK, ZONE_STAGE } from "./zone.ts";

export default Alchemy.Stack(
  ZONE_STACK,
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    if (stage !== ZONE_STAGE) {
      return yield* Effect.die(
        new Error(`The zone stack has one stage: ${ZONE_STAGE}.`),
      );
    }
    const { earlyHints, minTls, zeroRtt } = yield* YapZone;
    return {
      earlyHints: earlyHints.value,
      minTlsVersion: minTls.value,
      zeroRtt: zeroRtt.value,
    };
  }),
);
