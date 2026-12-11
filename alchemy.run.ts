// Yap's infrastructure as code. See docs/alchemy.md for stages and phases.
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import { YapData } from "./infra/data.ts";
import { YapWorker } from "./infra/worker.ts";

export default Alchemy.Stack(
  "Yap",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const data = yield* YapData;
    const { web } = yield* YapWorker(data);
    return {
      url: web.url,
      workerName: web.workerName,
      databaseName: data.db.databaseName,
    };
  }),
);
