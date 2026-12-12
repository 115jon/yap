// The realtime gateway Worker, on its own so one state owns it.
// Deploy: alchemy deploy -c infra/gateway.run.ts --stage prod
// REALTIME_TICKET_SECRET must be set to the app Worker's value.
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import {
  GATEWAY_STACK,
  GATEWAY_STAGE,
  PROD_APP_WORKER,
  YapGateway,
} from "./gateway.ts";

export default Alchemy.Stack(
  GATEWAY_STACK,
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    if (stage !== GATEWAY_STAGE) {
      return yield* Effect.die(
        new Error(`The gateway stack has one stage: ${GATEWAY_STAGE}.`),
      );
    }
    const gateway = yield* YapGateway(PROD_APP_WORKER);
    return { workerName: gateway?.workerName };
  }),
);
