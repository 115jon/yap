import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import { carriedAssetsBucketName, isThrowawayStage } from "./stages.ts";

/** D1 migrations, as `wrangler d1 migrations apply` used them. */
export const MIGRATIONS_DIR = "./migrations";

/**
 * `migrations/` starts at 004 and assumes the base tables of d1_schema.sql,
 * so a new database cannot start empty. Throwaway stages clone the preview
 * database instead: they get its tables, its data and its migration history,
 * then apply only the migrations their branch adds.
 */
export const PREVIEW_DATABASE_NAME = "ralph-chat-db-preview";

/**
 * The full current schema, as the worker tests load it. `alchemy dev` runs D1
 * locally, where `clone` cannot reach the preview database, so local D1 is
 * seeded from this file instead of from the migrations.
 */
export const LOCAL_SCHEMA_FILE = "./d1_schema.sql";

/**
 * Yap's data: D1, KV, R2 (attachments, and the carried build files in a bucket
 * of their own) and the background task queue with its dead-letter queue.
 * Throwaway stages get fresh resources named by Alchemy.
 */
export const YapData = Effect.gen(function* () {
  const { stage } = yield* Alchemy.Stack;
  const { dev } = yield* Alchemy.AlchemyContext;
  if (!isThrowawayStage(stage)) {
    // Prod and preview data are adopted in a later change.
    return yield* Effect.die(
      new Error(
        `Stage '${stage}' is not deployable yet: only scratch and pr-<n> stages are.`,
      ),
    );
  }
  const db = yield* Cloudflare.D1.Database(
    "Db",
    dev
      ? { importFiles: [LOCAL_SCHEMA_FILE] }
      : { migrations: MIGRATIONS_DIR, clone: { name: PREVIEW_DATABASE_NAME } },
  );
  const cache = yield* Cloudflare.KV.Namespace("Cache");
  const bucket = yield* Cloudflare.R2.Bucket("Bucket", { forceDestroy: true });
  const carriedAssets = yield* Cloudflare.R2.Bucket("CarriedAssets", {
    name: carriedAssetsBucketName(stage),
    forceDestroy: isThrowawayStage(stage),
  });
  const backgroundTasksDlq =
    yield* Cloudflare.Queues.Queue("BackgroundTasksDlq");
  const backgroundTasks = yield* Cloudflare.Queues.Queue("BackgroundTasks");
  return {
    db,
    cache,
    bucket,
    carriedAssets,
    backgroundTasks,
    backgroundTasksDlq,
  };
});
