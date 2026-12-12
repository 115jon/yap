// The realtime gateway Worker, on its own so one state owns it.
// Deploy: alchemy deploy -c infra/gateway.run.ts --stage prod
// REALTIME_TICKET_SECRET must be the app Worker's value, which lives in the
// repository's GitHub secret. A deploy outside CI is refused unless
// REALTIME_TICKET_SECRET_ROTATION=1 says the same new value is also being put
// on the app Worker and into that secret.
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import {
  GATEWAY_STACK,
  GATEWAY_STAGE,
  PROD_APP_WORKER,
  YapGateway,
} from "./gateway.ts";

/**
 * Why the ticket secret can't be trusted for this run, or null. A wrong value
 * deploys fine and then answers 401 to every upgrade, so this stops it first.
 */
function ticketSecretProblem(env: NodeJS.ProcessEnv, argv: string[]) {
  const value = env.REALTIME_TICKET_SECRET ?? "";
  if (value.length < 32 || /placeholder|changeme|example|dummy/i.test(value)) {
    return "REALTIME_TICKET_SECRET looks like a placeholder: use the GitHub secret's value.";
  }
  const deploying = argv.includes("deploy");
  const inCi = env.GITHUB_ACTIONS === "true";
  if (deploying && !inCi && env.REALTIME_TICKET_SECRET_ROTATION !== "1") {
    return "Deploy the gateway from CI, or set REALTIME_TICKET_SECRET_ROTATION=1 while rotating the secret on the app Worker and in GitHub too.";
  }
  return null;
}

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
    const problem = ticketSecretProblem(process.env, process.argv);
    if (problem) return yield* Effect.die(new Error(problem));
    const gateway = yield* YapGateway(PROD_APP_WORKER);
    return { workerName: gateway?.workerName };
  }),
);
