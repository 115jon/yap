/**
 * Zone-wide settings for the zone that serves Yap.
 *
 * These apply to every site in the zone, not only Yap, so they live in
 * their own stack (`infra/zone.run.ts`) with a single stage. Destroying a
 * Yap stage never touches them.
 *
 * Every resource here is retained: destroying this stack leaves the zone
 * and its settings as they are. A zone setting restores its pre-Alchemy
 * value only when its resource is destroyed without retain.
 *
 * - Early Hints: send `103 Early Hints` for `Link` preload headers.
 * - Minimum TLS 1.2. A per-hostname override needs Advanced Certificate
 *   Manager, so the minimum is set for the whole zone.
 * - 0-RTT: resumed TLS connections may send the request with the handshake.
 *   Such early data can be replayed, so the server answers non-idempotent
 *   requests sent in it with `425 Too Early` and the client retries.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { adopt } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";

import { ZONE } from "./stages.ts";

export const ZONE_STACK = "YapZone";
export const ZONE_STAGE = "prod";

export const YapZone = Effect.gen(function* () {
  const zone = yield* Cloudflare.Zone.Zone("Zone", { name: ZONE }).pipe(
    adopt(true),
    RemovalPolicy.retain(),
  );

  const earlyHints = yield* Cloudflare.Zone.Setting("EarlyHints", {
    zoneId: zone.zoneId,
    settingId: "early_hints",
    value: "on",
  }).pipe(RemovalPolicy.retain());

  const minTls = yield* Cloudflare.Zone.Setting("MinTlsVersion", {
    zoneId: zone.zoneId,
    settingId: "min_tls_version",
    value: "1.2",
  }).pipe(RemovalPolicy.retain());

  const zeroRtt = yield* Cloudflare.Zone.Setting("ZeroRtt", {
    zoneId: zone.zoneId,
    settingId: "0rtt",
    value: "on",
  }).pipe(RemovalPolicy.retain());

  return { zone, earlyHints, minTls, zeroRtt };
});
