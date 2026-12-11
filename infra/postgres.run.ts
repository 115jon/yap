// Postgres origin for Yap: tunnel, Access gate and Hyperdrive configs.
// Deploy: alchemy deploy -c infra/postgres.run.ts --stage prod
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import { POSTGRES_STACK, POSTGRES_STAGE, YapPostgres } from "./postgres.ts";

export default Alchemy.Stack(
  POSTGRES_STACK,
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    if (stage !== POSTGRES_STAGE) {
      return yield* Effect.die(
        new Error(`The Postgres stack has one stage: ${POSTGRES_STAGE}.`),
      );
    }
    const { tunnel, fresh, cached } = yield* YapPostgres;
    return {
      tunnelId: tunnel.tunnelId,
      hyperdriveId: fresh.hyperdriveId,
      cachedHyperdriveId: cached.hyperdriveId,
    };
  }),
);
