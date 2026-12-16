/**
 * Alchemy stages for Yap.
 *
 * - `prod`: the live Worker `ralph-meet` and its data, adopted (phases 1-3).
 * - `preview`: the shared preview data and the "main" preview deploy-web
 *   smoke tests before production (replaces the Worker Preview "main").
 * - `pr-<number>`: one per pull request, destroyed when the PR closes.
 * - `mobile-dev`: local Worker code against production data (`.ref`).
 * - anything else: a scratch stage with its own throwaway resources.
 */
export type StageKind = "prod" | "preview" | "pr" | "mobile-dev" | "scratch";

export const PROD_STAGE = "prod";
export const PREVIEW_STAGE = "preview";
export const MOBILE_DEV_STAGE = "mobile-dev";

export const stageKind = (stage: string): StageKind => {
  if (stage === PROD_STAGE) return "prod";
  if (stage === PREVIEW_STAGE) return "preview";
  if (stage === MOBILE_DEV_STAGE) return "mobile-dev";
  if (/^pr-\d+$/.test(stage)) return "pr";
  return "scratch";
};

/** Stages whose resources are disposable: deleting them loses nothing. */
export const isThrowawayStage = (stage: string): boolean => {
  const kind = stageKind(stage);
  return kind === "pr" || kind === "scratch";
};

/**
 * The bucket of earlier builds' client files (src/server/carried-assets.ts).
 * It holds same-origin scripts served with a year-long cache, so it is its own
 * bucket: nothing user-writable shares it. Production and the shared preview
 * have fixed names (wrangler.toml binds the same ones); every other stage gets
 * a bucket of its own, named by Alchemy, so none can reach production's.
 */
export const PROD_CARRIED_ASSETS_BUCKET = "yap-carried-assets";
export const PREVIEW_CARRIED_ASSETS_BUCKET = "yap-carried-assets-preview";

export const carriedAssetsBucketName = (stage: string): string | undefined => {
  const kind = stageKind(stage);
  if (kind === "prod") return PROD_CARRIED_ASSETS_BUCKET;
  if (kind === "preview") return PREVIEW_CARRIED_ASSETS_BUCKET;
  return undefined;
};

/** Production's custom domain. The legacy domain is attached by hand, not here. */
export const PROD_DOMAIN = "yap.115jon.com";
export const ZONE = "115jon.com";

/**
 * The custom domain for a stage, or none (workers.dev only).
 *
 * Other stages can opt in with `YAP_STAGE_DOMAIN`, a single-level
 * `*.115jon.com` name (Universal SSL covers one level), never production's.
 */
export const stageDomain = (stage: string): string | undefined => {
  if (stageKind(stage) === "prod") return PROD_DOMAIN;
  const requested = process.env.YAP_STAGE_DOMAIN?.trim();
  if (!requested) return undefined;
  const label = requested.endsWith(`.${ZONE}`)
    ? requested.slice(0, -ZONE.length - 1)
    : "";
  if (!label || label.includes(".") || requested === PROD_DOMAIN) {
    throw new Error(
      `YAP_STAGE_DOMAIN must be <name>.${ZONE} and not ${PROD_DOMAIN}.`,
    );
  }
  return requested;
};
