import { postgresEnabled } from "@/server/postgres";
import {
  processMessagePostprocessingTask,
  type MessagePostprocessingOutcome,
  type MessagePostprocessingTask,
} from "@/services/message.service";
export type { MessagePostprocessingTask } from "@/services/message.service";
import { fcmSenderFor } from "@/server/fcm";
import { sendMessagePushes } from "@/services/push.service";
import {
  DEADLOCK_REFRESH_TASK,
  parseDeadlockRefreshTask,
  type DeadlockRefreshTask,
} from "@/services/deadlock/tasks";
import {
  processR2CleanupTask,
  recordR2CleanupFailure,
  type R2CleanupTask,
} from "@/services/r2-cleanup.service";
import {
  backfillSearchPage,
  claimSearchBackfill,
  indexMessage,
  markSearchIndexDirtySafely,
  purgeChannelsFromIndex,
  readSearchGeneration,
  releaseSearchBackfill,
  type SearchBackfillCursor,
} from "@/services/message-search-index.service";

const BACKGROUND_TASK_VERSION = 1 as const;
/**
 * Queued by earlier versions to drop cached member lists; those lists are no
 * longer cached, so a message still in the queue is acknowledged and ignored.
 */
const RETIRED_PRESENCE_CACHE_TASK = "presence.cache.invalidate" as const;
const MESSAGE_POSTPROCESS_TASK = "message.postprocess" as const;
const R2_CLEANUP_TASK = "r2.cleanup" as const;
const SEARCH_INDEX_TASK = "search.index" as const;
const SEARCH_BACKFILL_TASK = "search.backfill" as const;
const SEARCH_PURGE_TASK = "search.purge" as const;
/** Channel ids in one search.purge task (a server rarely has more). */
const SEARCH_PURGE_MAX_CHANNELS = 1000;
/**
 * Delivery attempts after which a failing search.index update counts as lost:
 * the consumer's `max_retries` (wrangler.toml, infra/worker.ts). Marking at
 * this attempt, not after it, errs toward distrusting the index.
 */
const SEARCH_INDEX_MAX_ATTEMPTS = 5;
const MAX_QUEUE_MESSAGE_BYTES = 120 * 1024;
const MESSAGE_POSTPROCESSING_MAX_ATTEMPTS = 10;
const MESSAGE_POSTPROCESSING_BASE_DELAY_MS = 60_000;
const MESSAGE_POSTPROCESSING_MAX_DELAY_MS = 6 * 60 * 60 * 1000;

export function messagePostprocessingRetryDelayMs(attempt: number): number {
  return Math.min(
    MESSAGE_POSTPROCESSING_MAX_DELAY_MS,
    MESSAGE_POSTPROCESSING_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1),
  );
}

function nextMessagePostprocessingAttemptAt(
  attempt: number,
  now = Date.now(),
): string {
  return new Date(
    now + messagePostprocessingRetryDelayMs(attempt),
  ).toISOString();
}
const MESSAGE_POSTPROCESSING_RETRY_LIMIT = 100;
/** Cloudflare Queues caps a delivery delay at 12 hours. */
const MAX_QUEUE_DELAY_SECONDS = 12 * 60 * 60;
/**
 * When a delayed queue retry is scheduled, the cron safety net waits this
 * much longer so the two do not race for the same attempt.
 */
const CRON_RETRY_SLACK_MS = 15 * 60 * 1000;

interface MessagePostprocessingEnvelopeTask extends MessagePostprocessingTask {
  type: typeof MESSAGE_POSTPROCESS_TASK;
}

interface R2CleanupEnvelopeTask extends R2CleanupTask {
  type: typeof R2_CLEANUP_TASK;
}

/** Bring one message's search index row in line with D1 (create/edit/delete). */
interface SearchIndexTask {
  type: typeof SEARCH_INDEX_TASK;
  messageId: string;
}

/** Remove the index rows of channels D1 deleted. */
interface SearchPurgeTask {
  type: typeof SEARCH_PURGE_TASK;
  channelIds: string[];
}

/**
 * Index one page of D1 messages after `after`, then queue the next page.
 * `generation` is the D1 search generation the backfill started from: the
 * last page records it as the one the index is complete for.
 */
interface SearchBackfillTask {
  type: typeof SEARCH_BACKFILL_TASK;
  generation: string;
  after?: SearchBackfillCursor;
}

type BackgroundTask =
  | MessagePostprocessingEnvelopeTask
  | R2CleanupEnvelopeTask
  | SearchIndexTask
  | SearchBackfillTask
  | SearchPurgeTask
  | DeadlockRefreshTask;

export interface BackgroundTaskEnvelope {
  version: typeof BACKGROUND_TASK_VERSION;
  task: BackgroundTask;
}

export interface BackgroundTaskRuntimeEnv {
  DB?: D1Database;
  BUCKET?: R2Bucket;
  MEETING_ROOM?: DurableObjectNamespace;
  BACKGROUND_TASKS?: Queue<BackgroundTaskEnvelope>;
  /** Service-account JSON for FCM; push is off without it. */
  FCM_SERVICE_ACCOUNT?: string;
  /** Postgres (message search index) via Hyperdrive, and its on/off flag. */
  PG?: Hyperdrive;
  POSTGRES_ENABLED?: string;
  POSTGRES_DEV?: string;
}

export interface BackgroundTaskConsumerEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  MEETING_ROOM: DurableObjectNamespace;
  /** Producer for delayed embed retries; the cron covers its absence. */
  BACKGROUND_TASKS?: Queue<BackgroundTaskEnvelope>;
  FCM_SERVICE_ACCOUNT?: string;
  PG?: Hyperdrive;
  POSTGRES_ENABLED?: string;
  POSTGRES_DEV?: string;
}

/** The postprocessing push hook for this env's database and FCM secret. */
function messagePushes(db: D1Database, fcmServiceAccount: string | undefined) {
  return (pushes: Parameters<typeof sendMessagePushes>[2]) =>
    sendMessagePushes(db, fcmSenderFor(fcmServiceAccount), pushes);
}

export type BackgroundTaskParseResult =
  | { ok: true; value: BackgroundTaskEnvelope }
  | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function taskSizeBytes(task: BackgroundTaskEnvelope): number {
  return new TextEncoder().encode(JSON.stringify(task)).byteLength;
}

function makeMessagePostprocessingTask(
  task: MessagePostprocessingTask,
): BackgroundTaskEnvelope {
  return {
    version: BACKGROUND_TASK_VERSION,
    task: {
      type: MESSAGE_POSTPROCESS_TASK,
      messageId: task.messageId,
      channelId: task.channelId,
      revision: task.revision,
      notify: task.notify !== false,
    },
  };
}

export function createMessagePostprocessingTask(
  task: MessagePostprocessingTask,
): BackgroundTaskEnvelope {
  const envelope = makeMessagePostprocessingTask(task);
  if (taskSizeBytes(envelope) > MAX_QUEUE_MESSAGE_BYTES) {
    throw new Error("Message postprocessing task exceeds Queue size limit");
  }
  return envelope;
}

function makeR2CleanupTask(fileKey: string): BackgroundTaskEnvelope {
  return {
    version: BACKGROUND_TASK_VERSION,
    task: { type: R2_CLEANUP_TASK, fileKey },
  };
}

export function createR2CleanupTask(fileKey: string): BackgroundTaskEnvelope {
  const envelope = makeR2CleanupTask(fileKey);
  if (taskSizeBytes(envelope) > MAX_QUEUE_MESSAGE_BYTES) {
    throw new Error("R2 cleanup task exceeds Queue size limit");
  }
  return envelope;
}

function makeSearchIndexTask(messageId: string): BackgroundTaskEnvelope {
  return {
    version: BACKGROUND_TASK_VERSION,
    task: { type: SEARCH_INDEX_TASK, messageId },
  };
}

export function createSearchIndexTask(
  messageId: string,
): BackgroundTaskEnvelope {
  return makeSearchIndexTask(messageId);
}

function makeSearchPurgeTask(
  channelIds: readonly string[],
): BackgroundTaskEnvelope {
  return {
    version: BACKGROUND_TASK_VERSION,
    task: { type: SEARCH_PURGE_TASK, channelIds: [...channelIds] },
  };
}

function validSearchPurgeIds(channelIds: unknown): channelIds is string[] {
  return (
    Array.isArray(channelIds) &&
    channelIds.length > 0 &&
    channelIds.length <= SEARCH_PURGE_MAX_CHANNELS &&
    channelIds.every((id) => typeof id === "string" && id.trim().length > 0)
  );
}

export function createSearchPurgeTask(
  channelIds: readonly string[],
): BackgroundTaskEnvelope {
  if (!validSearchPurgeIds(channelIds)) {
    throw new Error(
      `Search purge task needs 1 to ${SEARCH_PURGE_MAX_CHANNELS} channel ids`,
    );
  }
  const envelope = makeSearchPurgeTask(channelIds);
  if (taskSizeBytes(envelope) > MAX_QUEUE_MESSAGE_BYTES) {
    throw new Error("Search purge task exceeds Queue size limit");
  }
  return envelope;
}

function makeSearchBackfillTask(
  generation: string,
  after?: SearchBackfillCursor,
): BackgroundTaskEnvelope {
  return {
    version: BACKGROUND_TASK_VERSION,
    task: after
      ? {
          type: SEARCH_BACKFILL_TASK,
          generation,
          after: { createdAt: after.createdAt, id: after.id },
        }
      : { type: SEARCH_BACKFILL_TASK, generation },
  };
}

export function createSearchBackfillTask(
  generation: string,
  after?: SearchBackfillCursor,
): BackgroundTaskEnvelope {
  return makeSearchBackfillTask(generation, after);
}

export function parseBackgroundTask(value: unknown): BackgroundTaskParseResult {
  if (!isRecord(value)) {
    return { ok: false, reason: "malformed-task" };
  }
  if (value.version !== BACKGROUND_TASK_VERSION) {
    return {
      ok: false,
      reason:
        typeof value.version === "number" &&
        value.version > BACKGROUND_TASK_VERSION
          ? "unsupported-future-version"
          : "malformed-task",
    };
  }

  const task = value.task;
  if (!isRecord(task) || typeof task.type !== "string") {
    return { ok: false, reason: "malformed-task" };
  }

  if (task.type === RETIRED_PRESENCE_CACHE_TASK) {
    return { ok: false, reason: "retired-task" };
  }

  if (task.type === MESSAGE_POSTPROCESS_TASK) {
    if (
      typeof task.messageId !== "string" ||
      task.messageId.trim().length === 0 ||
      typeof task.channelId !== "string" ||
      task.channelId.trim().length === 0 ||
      typeof task.revision !== "number" ||
      !Number.isSafeInteger(task.revision) ||
      task.revision < 1 ||
      (task.notify !== undefined && typeof task.notify !== "boolean")
    ) {
      return { ok: false, reason: "malformed-task" };
    }
    const normalized = makeMessagePostprocessingTask({
      messageId: task.messageId,
      channelId: task.channelId,
      revision: task.revision,
      notify: task.notify !== false,
    });
    return taskSizeBytes(normalized) > MAX_QUEUE_MESSAGE_BYTES
      ? { ok: false, reason: "oversized-task" }
      : { ok: true, value: normalized };
  }

  if (task.type === R2_CLEANUP_TASK) {
    if (typeof task.fileKey !== "string" || task.fileKey.trim().length === 0) {
      return { ok: false, reason: "malformed-task" };
    }
    const normalized = makeR2CleanupTask(task.fileKey);
    return taskSizeBytes(normalized) > MAX_QUEUE_MESSAGE_BYTES
      ? { ok: false, reason: "oversized-task" }
      : { ok: true, value: normalized };
  }

  if (task.type === SEARCH_INDEX_TASK) {
    if (
      typeof task.messageId !== "string" ||
      task.messageId.trim().length === 0
    ) {
      return { ok: false, reason: "malformed-task" };
    }
    return { ok: true, value: makeSearchIndexTask(task.messageId) };
  }

  if (task.type === SEARCH_PURGE_TASK) {
    if (!validSearchPurgeIds(task.channelIds)) {
      return { ok: false, reason: "malformed-task" };
    }
    const normalized = makeSearchPurgeTask(task.channelIds);
    return taskSizeBytes(normalized) > MAX_QUEUE_MESSAGE_BYTES
      ? { ok: false, reason: "oversized-task" }
      : { ok: true, value: normalized };
  }

  if (task.type === SEARCH_BACKFILL_TASK) {
    if (typeof task.generation !== "string" || !/^\d+$/.test(task.generation)) {
      return { ok: false, reason: "malformed-task" };
    }
    const generation = task.generation;
    if (task.after === undefined) {
      return { ok: true, value: makeSearchBackfillTask(generation) };
    }
    const after = task.after;
    if (
      !isRecord(after) ||
      typeof after.createdAt !== "string" ||
      typeof after.id !== "string" ||
      after.id.length === 0
    ) {
      return { ok: false, reason: "malformed-task" };
    }
    return {
      ok: true,
      value: makeSearchBackfillTask(generation, {
        createdAt: after.createdAt,
        id: after.id,
      }),
    };
  }

  if (task.type === DEADLOCK_REFRESH_TASK) {
    const parsed = parseDeadlockRefreshTask(task);
    return parsed
      ? { ok: true, value: { version: BACKGROUND_TASK_VERSION, task: parsed } }
      : { ok: false, reason: "malformed-task" };
  }

  return { ok: false, reason: "unknown-task" };
}

async function broadcastTaskEvent(
  realtime: DurableObjectNamespace,
  target: { kind: "server" | "channel" | "user"; id: string },
  event: string,
  data: Record<string, unknown>,
): Promise<void> {
  try {
    const stub = realtime.get(realtime.idFromName("global-gateway"));
    const response = await stub.fetch("https://internal/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(target.kind === "server" ? { server_id: target.id } : {}),
        ...(target.kind === "channel" ? { channel_id: target.id } : {}),
        ...(target.kind === "user" ? { target_user_id: target.id } : {}),
        event,
        data,
      }),
    });
    if (!response.ok) {
      throw new Error(
        `Background realtime broadcast failed with status ${response.status}`,
      );
    }
  } catch (error: unknown) {
    console.error("Background realtime broadcast failed", error);
    throw error;
  }
}

async function processMessageTaskInRuntime(
  env: BackgroundTaskRuntimeEnv,
  task: MessagePostprocessingTask,
): Promise<MessagePostprocessingOutcome> {
  const db = env.DB;
  const realtime = env.MEETING_ROOM;
  if (!db || !realtime) {
    throw new Error("Message postprocessing bindings are unavailable");
  }
  return processMessagePostprocessingTask(
    db,
    task,
    (target, event, data) => broadcastTaskEvent(realtime, target, event, data),
    { push: messagePushes(db, env.FCM_SERVICE_ACCOUNT) },
  );
}

async function recordMessagePostprocessingJob(
  db: D1Database,
  task: MessagePostprocessingTask,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO message_postprocessing_jobs
         (message_id, revision, channel_id, notify)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(message_id, revision) DO UPDATE SET
         channel_id = excluded.channel_id,
         notify = excluded.notify`,
    )
    .bind(
      task.messageId,
      task.revision,
      task.channelId,
      task.notify === false ? 0 : 1,
    )
    .run();
}

async function clearMessagePostprocessingJob(
  db: D1Database,
  task: MessagePostprocessingTask,
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM message_postprocessing_jobs
       WHERE message_id = ? AND revision = ? AND channel_id = ?`,
    )
    .bind(task.messageId, task.revision, task.channelId)
    .run();
}

/**
 * Keep the job for another embed attempt: notifications already went out,
 * so the retry runs with notify off. Backs off exponentially, schedules a
 * delayed queue delivery when a producer is bound (the cron is the safety
 * net), and gives up after the attempt cap.
 */
async function deferMessagePostprocessingJob(
  db: D1Database,
  task: MessagePostprocessingTask,
  queue?: Queue<BackgroundTaskEnvelope>,
  now = Date.now(),
): Promise<{ attempts: number; gaveUp: boolean }> {
  const existing = await db
    .prepare(
      `SELECT attempts FROM message_postprocessing_jobs
       WHERE message_id = ? AND revision = ?`,
    )
    .bind(task.messageId, task.revision)
    .first<{ attempts: number }>();
  const attempts = Number(existing?.attempts ?? 0) + 1;

  if (attempts >= MESSAGE_POSTPROCESSING_MAX_ATTEMPTS) {
    console.warn("Giving up on message embeds after repeated failures", {
      messageId: task.messageId,
      revision: task.revision,
      attempts,
    });
    await clearMessagePostprocessingJob(db, task);
    return { attempts, gaveUp: true };
  }

  const delayMs = messagePostprocessingRetryDelayMs(attempts);
  let queued = false;
  if (queue) {
    try {
      await queue.send(
        createMessagePostprocessingTask({ ...task, notify: false }),
        {
          contentType: "json",
          delaySeconds: Math.min(
            MAX_QUEUE_DELAY_SECONDS,
            Math.ceil(delayMs / 1000),
          ),
        },
      );
      queued = true;
    } catch (error: unknown) {
      console.error("Failed to queue delayed embed retry", error);
    }
  }

  await db
    .prepare(
      `INSERT INTO message_postprocessing_jobs
         (message_id, revision, channel_id, notify, attempts, next_attempt_at)
       VALUES (?, ?, ?, 0, ?, ?)
       ON CONFLICT(message_id, revision) DO UPDATE SET
         notify = 0,
         attempts = excluded.attempts,
         next_attempt_at = excluded.next_attempt_at`,
    )
    .bind(
      task.messageId,
      task.revision,
      task.channelId,
      attempts,
      new Date(
        now + delayMs + (queued ? CRON_RETRY_SLACK_MS : 0),
      ).toISOString(),
    )
    .run();

  return { attempts, gaveUp: false };
}

/** Clear a finished job, or keep it for another embed attempt. */
async function settleMessagePostprocessingJob(
  db: D1Database,
  task: MessagePostprocessingTask,
  outcome: MessagePostprocessingOutcome | void,
  queue?: Queue<BackgroundTaskEnvelope>,
): Promise<void> {
  if (outcome?.retryEmbeds) {
    await deferMessagePostprocessingJob(db, task, queue);
    return;
  }
  await clearMessagePostprocessingJob(db, task);
}

/** Settled jobs older than this are deleted by the maintenance cron. */
export const SETTLED_POSTPROCESSING_JOB_RETENTION_DAYS = 7;
const POSTPROCESSING_PRUNE_CHUNK = 500;
const POSTPROCESSING_PRUNE_MAX_CHUNKS = 20;

/**
 * Delete jobs that ran out of attempts (settled: the retry sweep skips
 * them for good) and are past the retention, in chunks so one statement
 * never holds the database for long. `created_at` is SQLite's
 * `datetime('now')` (UTC, `YYYY-MM-DD HH:MM:SS`). Returns the rows deleted.
 */
export async function pruneSettledMessagePostprocessingJobs(
  db: D1Database,
  now = Date.now(),
): Promise<number> {
  const cutoff = new Date(
    now - SETTLED_POSTPROCESSING_JOB_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  )
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  let deleted = 0;
  for (let chunk = 0; chunk < POSTPROCESSING_PRUNE_MAX_CHUNKS; chunk += 1) {
    const result = await db
      .prepare(
        `DELETE FROM message_postprocessing_jobs
         WHERE rowid IN (
           SELECT rowid FROM message_postprocessing_jobs
           WHERE attempts >= ? AND created_at < ?
           ORDER BY created_at ASC
           LIMIT ?
         )`,
      )
      .bind(
        MESSAGE_POSTPROCESSING_MAX_ATTEMPTS,
        cutoff,
        POSTPROCESSING_PRUNE_CHUNK,
      )
      .run();
    const changes = Number(result.meta?.changes ?? 0);
    deleted += changes;
    if (changes < POSTPROCESSING_PRUNE_CHUNK) break;
  }
  return deleted;
}

export async function retryMessagePostprocessing(
  env: BackgroundTaskRuntimeEnv,
  limit = MESSAGE_POSTPROCESSING_RETRY_LIMIT,
): Promise<void> {
  const db = env.DB;
  if (!db || !env.MEETING_ROOM) {
    throw new Error("Message postprocessing retry bindings are unavailable");
  }
  const safeLimit = Number.isFinite(limit)
    ? Math.max(
        1,
        Math.min(MESSAGE_POSTPROCESSING_RETRY_LIMIT, Math.floor(limit)),
      )
    : MESSAGE_POSTPROCESSING_RETRY_LIMIT;
  const { results } = await db
    .prepare(
      `SELECT message_id, revision, channel_id, notify, attempts
        FROM message_postprocessing_jobs
        WHERE attempts < ? AND next_attempt_at <= ?
        ORDER BY created_at ASC
        LIMIT ?`,
    )
    .bind(
      MESSAGE_POSTPROCESSING_MAX_ATTEMPTS,
      new Date().toISOString(),
      safeLimit,
    )
    .all<{
      message_id: string;
      revision: number;
      channel_id: string;
      notify: number;
      attempts: number;
    }>();

  for (const row of results ?? []) {
    const task: MessagePostprocessingTask = {
      messageId: row.message_id,
      channelId: row.channel_id,
      revision: Number(row.revision),
      notify: row.notify !== 0,
    };
    try {
      const outcome = await processMessageTaskInRuntime(env, task);
      await settleMessagePostprocessingJob(
        db,
        task,
        outcome,
        env.BACKGROUND_TASKS,
      );
    } catch (error: unknown) {
      console.error("Scheduled message postprocessing failed", error);
      const attempts = Math.min(
        MESSAGE_POSTPROCESSING_MAX_ATTEMPTS,
        Number(row.attempts ?? 0) + 1,
      );
      await db
        .prepare(
          `UPDATE message_postprocessing_jobs
           SET attempts = ?, next_attempt_at = ?
           WHERE message_id = ? AND revision = ?`,
        )
        .bind(
          attempts,
          nextMessagePostprocessingAttemptAt(attempts),
          task.messageId,
          task.revision,
        )
        .run();
    }
  }
}

export function scheduleMessagePostprocessing(
  env: BackgroundTaskRuntimeEnv,
  task: MessagePostprocessingTask,
  waitUntil?: (promise: Promise<unknown>) => void,
  options?: { outboxRecorded?: boolean },
): Promise<void> {
  const work = (async () => {
    const db = env.DB;
    if (db && !options?.outboxRecorded) {
      try {
        await recordMessagePostprocessingJob(db, task);
      } catch (error: unknown) {
        console.error(
          "Failed to record message postprocessing fallback",
          error,
        );
      }
    }
    if (env.BACKGROUND_TASKS) {
      try {
        await env.BACKGROUND_TASKS.send(createMessagePostprocessingTask(task), {
          contentType: "json",
        });
        return;
      } catch (error: unknown) {
        console.error(
          "Message postprocessing publish failed; using direct fallback",
          error,
        );
      }
    }
    const outcome = await processMessageTaskInRuntime(env, task);
    if (db) await settleMessagePostprocessingJob(db, task, outcome);
  })();
  const settledWork = work.catch((error: unknown) => {
    console.error("Message postprocessing fallback failed", error);
  });
  if (waitUntil) waitUntil(settledWork);
  return settledWork;
}

export function scheduleR2Cleanup(
  env: BackgroundTaskRuntimeEnv,
  fileKey: string,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  const work = (async () => {
    if (env.BACKGROUND_TASKS) {
      try {
        await env.BACKGROUND_TASKS.send(createR2CleanupTask(fileKey), {
          contentType: "json",
        });
        return;
      } catch (error: unknown) {
        console.error(
          "R2 cleanup publish failed; using direct fallback",
          error,
        );
      }
    }

    const db = env.DB;
    const bucket = env.BUCKET;
    if (!db || !bucket) {
      throw new Error("R2 cleanup bindings are unavailable");
    }
    await processR2CleanupTask(db, bucket, { fileKey });
  })();
  const settledWork = work.catch((error: unknown) => {
    console.error("R2 cleanup fallback failed", error);
  });
  if (waitUntil) waitUntil(settledWork);
  return settledWork;
}

/**
 * Records that a search index update is being skipped because the Postgres
 * flag is off while a PG binding exists: the index no longer covers D1, so the
 * D1 generation moves on and search stops trusting the index until a backfill
 * starts from the new generation. Every skipped update bumps it (a backfill
 * that started between two skips must not be taken as covering the second).
 * D1 only; never touches Postgres.
 *
 * Without a PG binding nothing is recorded. So if search is turned off for
 * good, remove the binding as well as the flag: with the flag off and the
 * binding present, every message write costs a background D1 write.
 */
export function noteSearchIndexFlagOff(env: {
  DB?: D1Database;
  PG?: Hyperdrive;
  POSTGRES_ENABLED?: string;
  POSTGRES_DEV?: string;
}): Promise<void> {
  if (postgresEnabled(env) || !env.PG || !env.DB) return Promise.resolve();
  return markSearchIndexDirtySafely(env.DB, "flag-off");
}

/**
 * Queue a search index update for a message after it was created, edited or
 * deleted. A trial behind the Postgres flag: there is no inline fallback (the
 * index is derived data), so an update that is skipped (flag off, no queue) or
 * lost (the queue refused it) moves the D1 search generation, every time, and
 * search stays on D1 until a backfill catches the index up. Never throws and
 * never delays the D1 write: pass it to `waitUntil`, do not await it on the
 * write path.
 */
export function scheduleSearchIndex(
  env: BackgroundTaskRuntimeEnv,
  messageId: string,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  const work = (async () => {
    if (!postgresEnabled(env)) {
      await noteSearchIndexFlagOff(env);
      return;
    }
    const queue = env.BACKGROUND_TASKS;
    if (!queue) {
      if (env.DB) await markSearchIndexDirtySafely(env.DB, "no-queue");
      return;
    }
    try {
      await queue.send(createSearchIndexTask(messageId), {
        contentType: "json",
      });
    } catch (error: unknown) {
      console.error("search.index.publish_failed", error);
      if (env.DB) await markSearchIndexDirtySafely(env.DB, "publish-failed");
    }
  })();
  if (waitUntil) waitUntil(work);
  return work;
}

/**
 * Queue the removal of deleted channels' rows from the search index. Not
 * dirtying: search scopes channels from D1, so rows of a deleted channel can
 * never be returned; the purge is storage hygiene only. Does nothing when
 * Postgres is off or there is no queue. Never throws and never delays the D1
 * write: pass it to `waitUntil`, do not await it on the write path.
 */
export function scheduleSearchPurge(
  env: BackgroundTaskRuntimeEnv,
  channelIds: readonly string[],
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  const work = (async () => {
    const queue = env.BACKGROUND_TASKS;
    if (!postgresEnabled(env) || !queue || channelIds.length === 0) return;
    try {
      // A server can have more channels than one task holds.
      for (
        let start = 0;
        start < channelIds.length;
        start += SEARCH_PURGE_MAX_CHANNELS
      ) {
        await queue.send(
          createSearchPurgeTask(
            channelIds.slice(start, start + SEARCH_PURGE_MAX_CHANNELS),
          ),
          { contentType: "json" },
        );
      }
    } catch (error: unknown) {
      console.error("search.purge.publish_failed", error);
    }
  })();
  if (waitUntil) waitUntil(work);
  return work;
}

export type SearchBackfillStart = "started" | "running" | "unavailable";

/**
 * Start indexing every existing D1 message. "unavailable" when nothing was
 * sent (Postgres off, no queue or no database); "running" when a backfill
 * claimed less than 30 minutes ago still holds the lock (unless `force`).
 * Throws when the queue refuses the task, after releasing the lock.
 */
export async function startSearchBackfill(
  env: BackgroundTaskRuntimeEnv,
  options: { force?: boolean } = {},
): Promise<SearchBackfillStart> {
  const queue = env.BACKGROUND_TASKS;
  const db = env.DB;
  if (!postgresEnabled(env) || !queue || !db) return "unavailable";
  if (!(await claimSearchBackfill(db, options.force === true))) {
    return "running";
  }
  try {
    const generation = await readSearchGeneration(db);
    await queue.send(createSearchBackfillTask(generation), {
      contentType: "json",
    });
  } catch (error: unknown) {
    await releaseSearchBackfill(db).catch(() => undefined);
    throw error;
  }
  return "started";
}

export async function consumeBackgroundTaskBatch(
  batch: MessageBatch<unknown>,
  env: BackgroundTaskConsumerEnv,
): Promise<void> {
  // Messages in a batch are independent: a slow link preview in one must not
  // hold up the embeds (and notifications) of the others.
  await Promise.all(
    batch.messages.map((message) => consumeBackgroundTask(message, env)),
  );
}

async function consumeBackgroundTask(
  message: Message<unknown>,
  env: BackgroundTaskConsumerEnv,
): Promise<void> {
  const parsed = parseBackgroundTask(message.body);
  if (!parsed.ok) {
    if (
      parsed.reason === "unsupported-future-version" ||
      parsed.reason === "unknown-task" ||
      parsed.reason === "oversized-task"
    ) {
      message.retry();
    } else {
      message.ack();
    }
    return;
  }

  const task = parsed.value.task;
  try {
    if (task.type === MESSAGE_POSTPROCESS_TASK) {
      const outcome = await processMessagePostprocessingTask(
        env.DB,
        task,
        (target, event, data) =>
          broadcastTaskEvent(env.MEETING_ROOM, target, event, data),
        { push: messagePushes(env.DB, env.FCM_SERVICE_ACCOUNT) },
      );
      await settleMessagePostprocessingJob(
        env.DB,
        task,
        outcome,
        env.BACKGROUND_TASKS,
      );
    } else if (task.type === SEARCH_INDEX_TASK) {
      if (postgresEnabled(env)) {
        await indexMessage(env, task.messageId);
      } else {
        // Dropped, not retried: the index no longer covers D1.
        await noteSearchIndexFlagOff(env);
      }
    } else if (task.type === SEARCH_PURGE_TASK) {
      // Hygiene only: with the flag off there is nothing to do and nothing
      // to mark (search never reads these channels' rows).
      if (postgresEnabled(env)) {
        await purgeChannelsFromIndex(env, task.channelIds);
      }
    } else if (task.type === SEARCH_BACKFILL_TASK) {
      const next = await backfillSearchPage(env, task.after, task.generation);
      if (next) {
        if (!env.BACKGROUND_TASKS) {
          throw new Error("Search backfill needs the background task queue");
        }
        await env.BACKGROUND_TASKS.send(
          createSearchBackfillTask(task.generation, next),
          { contentType: "json" },
        );
      }
    } else if (task.type === DEADLOCK_REFRESH_TASK) {
      // Loaded on demand: most queue messages are embeds and cleanups.
      const { runDeadlockRefresh } =
        await import("@/services/deadlock/runtime");
      // Failures are written per account (backoff, Retry-After); the
      // message itself never retries, even when the run throws (the
      // accounts stay due and the cron picks them up).
      try {
        await runDeadlockRefresh(task.accountIds, task.reason);
      } catch (error: unknown) {
        console.error("Deadlock refresh failed; left to the cron", error);
      }
    } else {
      await processR2CleanupTask(env.DB, env.BUCKET, task);
    }
    message.ack();
  } catch (error: unknown) {
    if (task.type === R2_CLEANUP_TASK) {
      try {
        await recordR2CleanupFailure(env.DB, task.fileKey, error);
      } catch (recordError: unknown) {
        console.error("Failed to persist R2 cleanup retry", recordError);
      }
    }
    console.error("Background task processing failed; retrying message", error);
    if (
      task.type === SEARCH_INDEX_TASK &&
      message.attempts >= SEARCH_INDEX_MAX_ATTEMPTS
    ) {
      // The queue gives up on this update: the index is now behind D1.
      console.error("search.index.gave_up", task.messageId);
      await markSearchIndexDirtySafely(env.DB, "gave-up");
    }
    message.retry();
  }
}
