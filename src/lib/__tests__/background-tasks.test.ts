import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const processMessagePostprocessingTaskMock = vi.hoisted(() => vi.fn());
const processR2CleanupTaskMock = vi.hoisted(() => vi.fn());

vi.mock("@/services/message.service", () => ({
  processMessagePostprocessingTask: processMessagePostprocessingTaskMock,
}));

vi.mock("@/services/r2-cleanup.service", () => ({
  processR2CleanupTask: processR2CleanupTaskMock,
}));
import { setPostgresFactory } from "@/server/postgres";
import { installFakePostgres } from "@/server/__tests__/fake-postgres";
import { fakeSearchD1 } from "@/server/__tests__/fake-search-d1";
import { resetSearchGenerationCache } from "@/services/message-search-index.service";
import {
  createMessagePostprocessingTask,
  createSearchBackfillTask,
  createSearchIndexTask,
  createSearchPurgeTask,
  noteSearchIndexFlagOff,
  scheduleSearchIndex,
  scheduleSearchPurge,
  startSearchBackfill,
  createR2CleanupTask,
  parseBackgroundTask,
  consumeBackgroundTaskBatch,
  scheduleMessagePostprocessing,
  retryMessagePostprocessing,
  pruneSettledMessagePostprocessingJobs,
  messagePostprocessingRetryDelayMs,
  type MessagePostprocessingTask,
  type BackgroundTaskEnvelope,
} from "../background-tasks";

function consumerEnv(): {
  DB: D1Database;
  BUCKET: R2Bucket;
  MEETING_ROOM: DurableObjectNamespace;
} {
  return {
    DB: {} as D1Database,
    BUCKET: {} as R2Bucket,
    MEETING_ROOM: {} as DurableObjectNamespace,
  };
}

function successfulQueue(
  send: ReturnType<typeof vi.fn>,
): Queue<BackgroundTaskEnvelope> {
  return { send } as unknown as Queue<BackgroundTaskEnvelope>;
}

function createMessage(
  body: unknown,
  id: string,
): {
  id: string;
  timestamp: Date;
  body: unknown;
  attempts: number;
  ack: ReturnType<typeof vi.fn>;
  retry: ReturnType<typeof vi.fn>;
} {
  return {
    id,
    timestamp: new Date(),
    body,
    attempts: 1,
    ack: vi.fn(),
    retry: vi.fn(),
  };
}

describe("background task queue", () => {
  beforeEach(() => {
    processMessagePostprocessingTaskMock.mockReset();
    processR2CleanupTaskMock.mockReset();
  });

  it("validates versioned task envelopes and rejects unknown tasks", () => {
    const task = createR2CleanupTask("attachments/a.png");

    expect(parseBackgroundTask(task)).toEqual({ ok: true, value: task });
    expect(parseBackgroundTask({ version: 2, task })).toMatchObject({
      ok: false,
    });
    expect(
      parseBackgroundTask({
        version: 1,
        task: { type: "future.task", serverIds: ["server-1"] },
      }),
    ).toMatchObject({ ok: false });
    expect(parseBackgroundTask({ version: 1, task: null })).toMatchObject({
      ok: false,
    });
  });

  it("creates one compact message postprocessing task with a durable revision", () => {
    const task = createMessagePostprocessingTask({
      messageId: "message-1",
      channelId: "channel-1",
      revision: 7,
    });

    expect(task).toEqual({
      version: 1,
      task: {
        type: "message.postprocess",
        messageId: "message-1",
        channelId: "channel-1",
        revision: 7,
        notify: true,
      },
    });
    expect(parseBackgroundTask(task)).toEqual({ ok: true, value: task });
    expect(
      new TextEncoder().encode(JSON.stringify(task)).byteLength,
    ).toBeLessThan(128 * 1024);
  });

  it("acknowledges malformed messages and retries only failed valid tasks", async () => {
    processMessagePostprocessingTaskMock.mockRejectedValueOnce(
      new Error("postprocessing unavailable"),
    );
    const validMessage = createMessage(
      createMessagePostprocessingTask({
        messageId: "message-1",
        channelId: "channel-1",
        revision: 1,
      }),
      "valid",
    );
    const malformedMessage = createMessage({ nope: true }, "malformed");

    await consumeBackgroundTaskBatch(
      {
        queue: "ralph-meet-background-tasks",
        messages: [validMessage, malformedMessage],
      } as unknown as MessageBatch<unknown>,
      consumerEnv(),
    );

    expect(validMessage.retry).toHaveBeenCalledOnce();
    expect(validMessage.ack).not.toHaveBeenCalled();
    expect(malformedMessage.ack).toHaveBeenCalledOnce();
  });

  it("retries unsupported future task versions for DLQ handling", async () => {
    const message = createMessage(
      {
        version: 2,
        task: { type: "presence.cache.invalidate", serverIds: ["server-1"] },
      },
      "future",
    );

    await consumeBackgroundTaskBatch(
      {
        queue: "ralph-meet-background-tasks",
        messages: [message],
      } as unknown as MessageBatch<unknown>,
      consumerEnv(),
    );

    expect(message.retry).toHaveBeenCalledOnce();
    expect(message.ack).not.toHaveBeenCalled();
  });

  it("retries unknown task types for DLQ handling", async () => {
    const message = createMessage(
      {
        version: 1,
        task: { type: "future.task", serverIds: ["server-1"] },
      },
      "unknown",
    );

    await consumeBackgroundTaskBatch(
      {
        queue: "ralph-meet-background-tasks",
        messages: [message],
      } as unknown as MessageBatch<unknown>,
      consumerEnv(),
    );

    expect(message.retry).toHaveBeenCalledOnce();
    expect(message.ack).not.toHaveBeenCalled();
  });

  it("acknowledges and ignores a presence cache task left in the queue", async () => {
    const task = {
      version: 1,
      task: { type: "presence.cache.invalidate", serverIds: ["server-1"] },
    };
    expect(parseBackgroundTask(task)).toEqual({
      ok: false,
      reason: "retired-task",
    });
    const message = createMessage(task, "retired");

    await consumeBackgroundTaskBatch(
      {
        queue: "ralph-meet-background-tasks",
        messages: [message],
      } as unknown as MessageBatch<unknown>,
      consumerEnv(),
    );

    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it("records a message fallback row when queue publication and direct work fail", async () => {
    const calls: string[] = [];
    const db = {
      prepare(sql: string) {
        calls.push(sql);
        return {
          bind() {
            return {
              async run() {
                return { success: true, meta: { changes: 1 } };
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    const send = vi.fn(async () => {
      throw new Error("Queue unavailable");
    });
    processMessagePostprocessingTaskMock.mockRejectedValueOnce(
      new Error("postprocessing unavailable"),
    );
    const pending: Promise<unknown>[] = [];

    scheduleMessagePostprocessing(
      {
        DB: db,
        BACKGROUND_TASKS: successfulQueue(send),
      },
      {
        messageId: "message-1",
        channelId: "channel-1",
        revision: 3,
        notify: false,
      },
      (promise) => pending.push(promise),
    );

    await Promise.all(pending);

    expect(send).toHaveBeenCalledOnce();
    expect(
      calls.some((sql) => sql.includes("message_postprocessing_jobs")),
    ).toBe(true);
  });

  it("records the message outbox row before attempting Queue publication", async () => {
    const order: string[] = [];
    const db = {
      prepare(sql: string) {
        return {
          bind() {
            return {
              async run() {
                if (sql.includes("message_postprocessing_jobs")) {
                  order.push("outbox");
                }
                return { success: true, meta: { changes: 1 } };
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    const send = vi.fn(async () => {
      order.push("queue");
    });
    const pending: Promise<unknown>[] = [];

    scheduleMessagePostprocessing(
      {
        DB: db,
        BACKGROUND_TASKS: successfulQueue(send),
      },
      {
        messageId: "message-1",
        channelId: "channel-1",
        revision: 1,
      },
      (promise) => pending.push(promise),
    );

    await Promise.all(pending);

    expect(order).toEqual(["outbox", "queue"]);
  });

  it("acks successful message and R2 consumer tasks after clearing message outbox work", async () => {
    const calls: string[] = [];
    const db = {
      prepare(sql: string) {
        calls.push(sql);
        return {
          bind() {
            return {
              async run() {
                return { success: true, meta: { changes: 1 } };
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    const message = createMessage(
      createMessagePostprocessingTask({
        messageId: "message-1",
        channelId: "channel-1",
        revision: 1,
      }),
      "message-task",
    );
    const cleanup = createMessage(
      createR2CleanupTask("attachments/file.txt"),
      "cleanup-task",
    );
    processMessagePostprocessingTaskMock.mockResolvedValue(undefined);
    processR2CleanupTaskMock.mockResolvedValue(undefined);

    const env = consumerEnv();
    env.DB = db;
    await consumeBackgroundTaskBatch(
      {
        queue: "ralph-meet-background-tasks",
        messages: [message, cleanup],
      } as unknown as MessageBatch<unknown>,
      env,
    );

    expect(processMessagePostprocessingTaskMock).toHaveBeenCalledOnce();
    expect(processR2CleanupTaskMock).toHaveBeenCalledOnce();
    await expect(
      processMessagePostprocessingTaskMock.mock.results[0]?.value,
    ).resolves.toBe(undefined);
    expect(message.ack).toHaveBeenCalledOnce();
    expect(cleanup.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    expect(cleanup.retry).not.toHaveBeenCalled();
    expect(
      calls.filter((sql) =>
        sql.includes("DELETE FROM message_postprocessing_jobs"),
      ),
    ).toHaveLength(1);
  });

  it("retries failing message and R2 consumer tasks while retaining message outbox work", async () => {
    const calls: string[] = [];
    const db = {
      prepare(sql: string) {
        calls.push(sql);
        return {
          bind() {
            return {
              async run() {
                return { success: true, meta: { changes: 1 } };
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    const message = createMessage(
      createMessagePostprocessingTask({
        messageId: "message-1",
        channelId: "channel-1",
        revision: 1,
      }),
      "message-task-failing",
    );
    const cleanup = createMessage(
      createR2CleanupTask("attachments/file.txt"),
      "cleanup-task-failing",
    );
    processMessagePostprocessingTaskMock.mockRejectedValueOnce(
      new Error("postprocessing unavailable"),
    );
    processR2CleanupTaskMock.mockRejectedValueOnce(
      new Error("cleanup unavailable"),
    );

    const env = consumerEnv();
    env.DB = db;
    await consumeBackgroundTaskBatch(
      {
        queue: "ralph-meet-background-tasks",
        messages: [message, cleanup],
      } as unknown as MessageBatch<unknown>,
      env,
    );

    expect(message.retry).toHaveBeenCalledOnce();
    expect(cleanup.retry).toHaveBeenCalledOnce();
    expect(message.ack).not.toHaveBeenCalled();
    expect(cleanup.ack).not.toHaveBeenCalled();
    expect(
      calls.filter((sql) =>
        sql.includes("DELETE FROM message_postprocessing_jobs"),
      ),
    ).toHaveLength(0);
  });

  it("retries bounded message fallback rows and clears successful rows", async () => {
    const task: MessagePostprocessingTask = {
      messageId: "message-1",
      channelId: "channel-1",
      revision: 1,
      notify: false,
    };
    const calls: string[] = [];
    const db = {
      prepare(sql: string) {
        calls.push(sql);
        return {
          bind() {
            return {
              async all() {
                return {
                  results: [
                    {
                      message_id: task.messageId,
                      channel_id: task.channelId,
                      revision: task.revision,
                      notify: 0,
                    },
                  ],
                };
              },
              async first() {
                return null;
              },
              async run() {
                return { success: true, meta: { changes: 1 } };
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    const realtime = {
      idFromName: vi.fn(() => "global-id"),
      get: vi.fn(() => ({
        fetch: vi.fn(async () => new Response("OK")),
      })),
    } as unknown as DurableObjectNamespace;

    await retryMessagePostprocessing(
      {
        DB: db,
        MEETING_ROOM: realtime,
      },
      5,
    );

    expect(calls.some((sql) => sql.includes("SELECT message_id"))).toBe(true);
    expect(
      calls.some((sql) =>
        sql.includes("DELETE FROM message_postprocessing_jobs"),
      ),
    ).toBe(true);
  });

  function recordingDb(options: { attempts?: number } = {}) {
    const calls: Array<{ sql: string; args: unknown[] }> = [];
    const db = {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            calls.push({ sql, args });
            return {
              async first() {
                return sql.includes("SELECT attempts")
                  ? { attempts: options.attempts ?? 0 }
                  : null;
              },
              async all() {
                return { results: [] };
              },
              async run() {
                return { success: true, meta: { changes: 1 } };
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    return { db, calls };
  }

  it("keeps the job and queues a delayed, silent retry when embeds failed transiently", async () => {
    const { db, calls } = recordingDb({ attempts: 0 });
    const send = vi.fn(async () => undefined);
    const message = createMessage(
      createMessagePostprocessingTask({
        messageId: "message-1",
        channelId: "channel-1",
        revision: 1,
      }),
      "message-task-partial",
    );
    processMessagePostprocessingTaskMock.mockResolvedValue({
      retryEmbeds: true,
    });

    const env = {
      ...consumerEnv(),
      DB: db,
      BACKGROUND_TASKS: successfulQueue(send),
    };
    await consumeBackgroundTaskBatch(
      {
        queue: "ralph-meet-background-tasks",
        messages: [message],
      } as unknown as MessageBatch<unknown>,
      env,
    );

    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    expect(
      calls.some(({ sql }) =>
        sql.includes("DELETE FROM message_postprocessing_jobs"),
      ),
    ).toBe(false);
    const upsert = calls.find(({ sql }) =>
      sql.includes("ON CONFLICT(message_id, revision) DO UPDATE SET"),
    );
    expect(upsert?.sql).toContain("notify = 0");
    expect(upsert?.args.slice(0, 4)).toEqual(["message-1", 1, "channel-1", 1]);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        task: expect.objectContaining({
          type: "message.postprocess",
          messageId: "message-1",
          notify: false,
        }),
      }),
      { contentType: "json", delaySeconds: 60 },
    );
  });

  it("gives up and clears the job once embed retries are exhausted", async () => {
    const { db, calls } = recordingDb({ attempts: 9 });
    const send = vi.fn(async () => undefined);
    const message = createMessage(
      createMessagePostprocessingTask({
        messageId: "message-1",
        channelId: "channel-1",
        revision: 1,
      }),
      "message-task-exhausted",
    );
    processMessagePostprocessingTaskMock.mockResolvedValue({
      retryEmbeds: true,
    });

    await consumeBackgroundTaskBatch(
      {
        queue: "ralph-meet-background-tasks",
        messages: [message],
      } as unknown as MessageBatch<unknown>,
      {
        ...consumerEnv(),
        DB: db,
        BACKGROUND_TASKS: successfulQueue(send),
      },
    );

    expect(send).not.toHaveBeenCalled();
    expect(
      calls.some(({ sql }) =>
        sql.includes("DELETE FROM message_postprocessing_jobs"),
      ),
    ).toBe(true);
  });

  it("backs embed retries off exponentially up to the cap", () => {
    expect(messagePostprocessingRetryDelayMs(1)).toBe(60_000);
    expect(messagePostprocessingRetryDelayMs(2)).toBe(120_000);
    expect(messagePostprocessingRetryDelayMs(5)).toBe(16 * 60_000);
    expect(messagePostprocessingRetryDelayMs(20)).toBe(6 * 60 * 60 * 1000);
  });

  it("defers cron-retried rows whose embeds still fail instead of clearing them", async () => {
    const { db, calls } = recordingDb({ attempts: 2 });
    const realDb = db as unknown as {
      prepare(sql: string): { bind(...args: unknown[]): unknown };
    };
    const originalPrepare = realDb.prepare.bind(realDb);
    realDb.prepare = (sql: string) => {
      const statement = originalPrepare(sql) as {
        bind(...args: unknown[]): Record<string, unknown>;
      };
      if (!sql.includes("SELECT message_id")) return statement;
      return {
        bind: (...args: unknown[]) => ({
          ...statement.bind(...args),
          async all() {
            return {
              results: [
                {
                  message_id: "message-1",
                  channel_id: "channel-1",
                  revision: 1,
                  notify: 0,
                  attempts: 2,
                },
              ],
            };
          },
        }),
      };
    };
    processMessagePostprocessingTaskMock.mockResolvedValue({
      retryEmbeds: true,
    });

    await retryMessagePostprocessing(
      {
        DB: db,
        MEETING_ROOM: {} as DurableObjectNamespace,
      },
      5,
    );

    expect(
      calls.some(({ sql }) =>
        sql.includes("DELETE FROM message_postprocessing_jobs"),
      ),
    ).toBe(false);
    const upsert = calls.find(({ sql }) =>
      sql.includes("ON CONFLICT(message_id, revision) DO UPDATE SET"),
    );
    expect(upsert?.args[3]).toBe(3);
  });
});

describe("pruneSettledMessagePostprocessingJobs", () => {
  function pruneDb(changesPerCall: number[]) {
    const calls: Array<{ sql: string; args: unknown[] }> = [];
    const db = {
      prepare(sql: string) {
        return {
          bind: (...args: unknown[]) => ({
            run: async () => {
              calls.push({ sql, args });
              return { meta: { changes: changesPerCall.shift() ?? 0 } };
            },
          }),
        };
      },
    } as unknown as D1Database;
    return { db, calls };
  }

  const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);

  it("deletes only jobs out of attempts and older than 7 days", async () => {
    const { db, calls } = pruneDb([3]);
    const deleted = await pruneSettledMessagePostprocessingJobs(db, NOW);

    expect(deleted).toBe(3);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain("DELETE FROM message_postprocessing_jobs");
    expect(calls[0].sql).toContain("attempts >= ?");
    expect(calls[0].sql).toContain("created_at < ?");
    // attempts cap, the cutoff in SQLite's datetime format, the chunk size.
    expect(calls[0].args).toEqual([10, "2026-12-04 12:00:00", 500]);
  });

  it("keeps going while chunks come back full, then stops", async () => {
    const { db, calls } = pruneDb([500, 500, 12]);
    expect(await pruneSettledMessagePostprocessingJobs(db, NOW)).toBe(1012);
    expect(calls).toHaveLength(3);
  });

  it("stops at the per-run chunk limit", async () => {
    const { db, calls } = pruneDb(new Array(50).fill(500));
    expect(await pruneSettledMessagePostprocessingJobs(db, NOW)).toBe(20 * 500);
    expect(calls).toHaveLength(20);
  });

  it("does nothing more after an empty first chunk", async () => {
    const { db, calls } = pruneDb([0]);
    expect(await pruneSettledMessagePostprocessingJobs(db, NOW)).toBe(0);
    expect(calls).toHaveLength(1);
  });
});

describe("search index tasks", () => {
  const messageRow = {
    id: "m1",
    channel_id: "c1",
    author_id: "u1",
    content: "hello",
    created_at: "2026-12-01T10:00:00.000Z",
    content_revision: 2,
  };
  const ON = { POSTGRES_ENABLED: "true" };

  async function consume(
    body: unknown,
    env: Parameters<typeof consumeBackgroundTaskBatch>[1],
    attempts = 1,
  ) {
    const message = createMessage(body, "search-task");
    message.attempts = attempts;
    await consumeBackgroundTaskBatch(
      {
        queue: "ralph-meet-background-tasks",
        messages: [message],
      } as unknown as MessageBatch<unknown>,
      env,
    );
    return message;
  }

  beforeEach(() => {
    resetSearchGenerationCache();
  });
  afterEach(() => {
    setPostgresFactory(null);
    vi.restoreAllMocks();
  });

  it("parses and normalizes search tasks", () => {
    expect(parseBackgroundTask(createSearchIndexTask("m1"))).toEqual({
      ok: true,
      value: createSearchIndexTask("m1"),
    });
    expect(
      parseBackgroundTask({
        version: 1,
        task: { type: "search.index", messageId: " " },
      }),
    ).toEqual({ ok: false, reason: "malformed-task" });

    expect(parseBackgroundTask(createSearchBackfillTask("3"))).toEqual({
      ok: true,
      value: {
        version: 1,
        task: { type: "search.backfill", generation: "3" },
      },
    });
    const after = { createdAt: "2026-12-01T10:00:00.000Z", id: "m1" };
    expect(parseBackgroundTask(createSearchBackfillTask("3", after))).toEqual({
      ok: true,
      value: {
        version: 1,
        task: { type: "search.backfill", generation: "3", after },
      },
    });
    expect(
      parseBackgroundTask({
        version: 1,
        task: {
          type: "search.backfill",
          generation: "3",
          after: { createdAt: 5 },
        },
      }),
    ).toEqual({ ok: false, reason: "malformed-task" });
    // A backfill without its generation could never be matched to D1.
    for (const generation of [undefined, 3, "", "x"]) {
      expect(
        parseBackgroundTask({
          version: 1,
          task: { type: "search.backfill", generation },
        }),
      ).toEqual({ ok: false, reason: "malformed-task" });
    }
  });

  describe("search.purge", () => {
    it("round-trips through parse", () => {
      const task = createSearchPurgeTask(["c1", "c2"]);
      expect(task).toEqual({
        version: 1,
        task: { type: "search.purge", channelIds: ["c1", "c2"] },
      });
      expect(parseBackgroundTask(task)).toEqual({ ok: true, value: task });
    });

    it("rejects malformed tasks", () => {
      const bad: unknown[] = [
        undefined,
        "c1",
        [],
        [""],
        ["c1", " "],
        ["c1", 2],
        Array.from({ length: 1001 }, (_, i) => `c${i}`),
      ];
      for (const channelIds of bad) {
        expect(
          parseBackgroundTask({
            version: 1,
            task: { type: "search.purge", channelIds },
          }),
        ).toEqual({ ok: false, reason: "malformed-task" });
      }
      expect(() => createSearchPurgeTask([])).toThrow();
      expect(() => createSearchPurgeTask([""])).toThrow();
    });

    it("accepts 1000 ids and rejects a task past the queue size limit", () => {
      const ids = Array.from({ length: 1000 }, (_, i) => `c${i}`);
      expect(parseBackgroundTask(createSearchPurgeTask(ids)).ok).toBe(true);
      const huge = ["x".repeat(130 * 1024)];
      expect(() => createSearchPurgeTask(huge)).toThrow(/size limit/);
      expect(
        parseBackgroundTask({
          version: 1,
          task: { type: "search.purge", channelIds: huge },
        }),
      ).toEqual({ ok: false, reason: "oversized-task" });
    });

    it("deletes the channels' index rows in the consumer", async () => {
      const pg = installFakePostgres();
      const d1 = fakeSearchD1();
      const message = await consume(createSearchPurgeTask(["c1", "c2"]), {
        ...consumerEnv(),
        DB: d1.db,
        PG: pg.binding,
        ...ON,
      });

      expect(message.ack).toHaveBeenCalledOnce();
      expect(pg.statements).toHaveLength(1);
      expect(pg.statements[0]?.text.replaceAll(/\s+/g, " ")).toContain(
        "DELETE FROM yap_search.messages WHERE channel_id = ANY(",
      );
      expect(pg.statements[0]?.values).toEqual(['{"c1","c2"}']);
      expect(d1.generationBumps()).toHaveLength(0);
    });

    it("does no Postgres call and does not dirty the index while the flag is off", async () => {
      const pg = installFakePostgres();
      const d1 = fakeSearchD1();
      const message = await consume(createSearchPurgeTask(["c1"]), {
        ...consumerEnv(),
        DB: d1.db,
        PG: pg.binding,
        POSTGRES_ENABLED: "false",
      });

      expect(message.ack).toHaveBeenCalledOnce();
      expect(pg.factory).not.toHaveBeenCalled();
      expect(pg.connectionStringReads).not.toHaveBeenCalled();
      expect(d1.calls).toHaveLength(0);
    });

    it("retries when Postgres fails", async () => {
      const pg = installFakePostgres(() => {
        throw new Error("pg down");
      });
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const message = await consume(createSearchPurgeTask(["c1"]), {
        ...consumerEnv(),
        DB: fakeSearchD1().db,
        PG: pg.binding,
        ...ON,
      });
      expect(message.retry).toHaveBeenCalledOnce();
      expect(message.ack).not.toHaveBeenCalled();
    });

    describe("scheduleSearchPurge", () => {
      const pg = installFakePostgres();
      const runtimeEnv = (extra: object) =>
        ({ CACHE: {} as KVNamespace, PG: pg.binding, ...extra }) as Parameters<
          typeof scheduleSearchPurge
        >[0];

      it("sends the task through waitUntil when on", async () => {
        const send = vi.fn(async () => undefined);
        const waitUntil = vi.fn();
        await scheduleSearchPurge(
          runtimeEnv({ ...ON, BACKGROUND_TASKS: successfulQueue(send) }),
          ["c1"],
          waitUntil,
        );
        expect(send).toHaveBeenCalledWith(createSearchPurgeTask(["c1"]), {
          contentType: "json",
        });
        expect(waitUntil).toHaveBeenCalledOnce();
      });

      it("splits more than 1000 channels across tasks", async () => {
        const send = vi.fn(async () => undefined);
        const ids = Array.from({ length: 1001 }, (_, i) => `c${i}`);
        await scheduleSearchPurge(
          runtimeEnv({ ...ON, BACKGROUND_TASKS: successfulQueue(send) }),
          ids,
        );
        expect(send).toHaveBeenCalledTimes(2);
      });

      it("does nothing when off, without a queue or without ids", async () => {
        const send = vi.fn();
        await scheduleSearchPurge(
          runtimeEnv({
            POSTGRES_ENABLED: "false",
            BACKGROUND_TASKS: successfulQueue(send),
          }),
          ["c1"],
        );
        await scheduleSearchPurge(runtimeEnv({ ...ON }), ["c1"]);
        await scheduleSearchPurge(
          runtimeEnv({ ...ON, BACKGROUND_TASKS: successfulQueue(send) }),
          [],
        );
        expect(send).not.toHaveBeenCalled();
      });

      it("logs a publish failure and never throws", async () => {
        const send = vi.fn(async () => {
          throw new Error("queue down");
        });
        const error = vi
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        await expect(
          scheduleSearchPurge(
            runtimeEnv({ ...ON, BACKGROUND_TASKS: successfulQueue(send) }),
            ["c1"],
          ),
        ).resolves.toBeUndefined();
        expect(error).toHaveBeenCalledWith(
          "search.purge.publish_failed",
          expect.any(Error),
        );
      });
    });
  });

  describe("search.index while the flag is off", () => {
    it("acks, calls nothing in Postgres, and marks the index dirty for every skipped update", async () => {
      const pg = installFakePostgres();
      const d1 = fakeSearchD1({ row: messageRow });
      const env = {
        ...consumerEnv(),
        DB: d1.db,
        PG: pg.binding,
        POSTGRES_ENABLED: "false",
      };

      const first = await consume(createSearchIndexTask("m1"), env);
      const second = await consume(createSearchIndexTask("m2"), env);

      for (const message of [first, second]) {
        expect(message.ack).toHaveBeenCalledOnce();
        expect(message.retry).not.toHaveBeenCalled();
      }
      expect(d1.generationBumps()).toHaveLength(2);
      // No message read, no other D1 statement.
      expect(d1.calls).toHaveLength(2);
      expect(pg.factory).not.toHaveBeenCalled();
      expect(pg.connectionStringReads).not.toHaveBeenCalled();
    });

    it("treats an unset flag as off", async () => {
      const pg = installFakePostgres();
      const d1 = fakeSearchD1({ row: messageRow });
      await consume(createSearchIndexTask("m1"), {
        ...consumerEnv(),
        DB: d1.db,
        PG: pg.binding,
      });
      expect(d1.generationBumps()).toHaveLength(1);
      expect(pg.factory).not.toHaveBeenCalled();
    });

    it("has nothing to mark without a PG binding", async () => {
      const d1 = fakeSearchD1();
      const message = await consume(createSearchIndexTask("m1"), {
        ...consumerEnv(),
        DB: d1.db,
        POSTGRES_ENABLED: "true",
      });
      expect(message.ack).toHaveBeenCalledOnce();
      expect(d1.calls).toHaveLength(0);
    });
  });

  it("upserts the current row for a search.index task", async () => {
    const pg = installFakePostgres();
    const d1 = fakeSearchD1({ row: messageRow });

    const message = await consume(createSearchIndexTask("m1"), {
      ...consumerEnv(),
      DB: d1.db,
      PG: pg.binding,
      ...ON,
    });

    expect(message.ack).toHaveBeenCalledOnce();
    expect(pg.statements).toHaveLength(1);
    expect(pg.statements[0]?.text).toContain("INSERT INTO yap_search.messages");
    expect(d1.generationBumps()).toHaveLength(0);
  });

  it("tombstones the index row when the message no longer exists", async () => {
    const pg = installFakePostgres();
    const d1 = fakeSearchD1();

    const message = await consume(createSearchIndexTask("gone"), {
      ...consumerEnv(),
      DB: d1.db,
      PG: pg.binding,
      ...ON,
    });

    expect(message.ack).toHaveBeenCalledOnce();
    expect(pg.statements).toHaveLength(1);
    expect(pg.statements[0]?.text).toContain("deleted = true");
    expect(pg.statements[0]?.values).toEqual(["gone"]);
  });

  describe("a failing search.index task", () => {
    const failing = () => {
      const pg = installFakePostgres(() => {
        throw new Error("pg down");
      });
      const d1 = fakeSearchD1({ row: messageRow });
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      return {
        d1,
        env: { ...consumerEnv(), DB: d1.db, PG: pg.binding, ...ON },
      };
    };

    it.each([1, 2, 4])(
      "retries on attempt %i without marking dirty",
      async (attempts) => {
        const { d1, env } = failing();
        const message = await consume(
          createSearchIndexTask("m1"),
          env,
          attempts,
        );
        expect(message.retry).toHaveBeenCalledOnce();
        expect(message.ack).not.toHaveBeenCalled();
        expect(d1.generationBumps()).toHaveLength(0);
      },
    );

    it.each([5, 6])(
      "marks the index dirty on attempt %i, the last the queue gives",
      async (attempts) => {
        const { d1, env } = failing();
        const message = await consume(
          createSearchIndexTask("m1"),
          env,
          attempts,
        );
        expect(message.retry).toHaveBeenCalledOnce();
        expect(d1.generationBumps()).toHaveLength(1);
      },
    );

    it("still retries when the dirty mark itself fails", async () => {
      const pg = installFakePostgres(() => {
        throw new Error("pg down");
      });
      const d1 = fakeSearchD1({
        row: messageRow,
        failRun: "search_index_state",
      });
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const message = await consume(
        createSearchIndexTask("m1"),
        { ...consumerEnv(), DB: d1.db, PG: pg.binding, ...ON },
        5,
      );
      expect(message.retry).toHaveBeenCalledOnce();
    });
  });

  it("queues the next backfill page after a full page, keeping the generation", async () => {
    const pg = installFakePostgres();
    const rows = Array.from({ length: 500 }, (_, i) => ({
      ...messageRow,
      id: `m${i}`,
      created_at: `2026-12-01T10:00:00.${String(i).padStart(3, "0")}Z`,
    }));
    const d1 = fakeSearchD1({ rows });
    const send = vi.fn(async () => undefined);
    const env = {
      ...consumerEnv(),
      DB: d1.db,
      PG: pg.binding,
      ...ON,
      BACKGROUND_TASKS: successfulQueue(send),
    };

    const message = await consume(createSearchBackfillTask("9"), env);

    expect(message.ack).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      createSearchBackfillTask("9", {
        createdAt: "2026-12-01T10:00:00.499Z",
        id: "m499",
      }),
      { contentType: "json" },
    );
    expect(pg.statements).toHaveLength(1);
  });

  it("writes the generation as the complete marker after a short backfill page", async () => {
    const pg = installFakePostgres();
    const d1 = fakeSearchD1({ rows: [messageRow] });
    const send = vi.fn(async () => undefined);
    const env = {
      ...consumerEnv(),
      DB: d1.db,
      PG: pg.binding,
      ...ON,
      BACKGROUND_TASKS: successfulQueue(send),
    };

    const message = await consume(createSearchBackfillTask("9"), env);

    expect(message.ack).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(pg.statements.map((statement) => statement.text)).toEqual([
      expect.stringContaining("INSERT INTO yap_search.messages"),
      expect.stringContaining("INSERT INTO yap_search.state"),
    ]);
    expect(pg.statements[1]?.values).toEqual(["backfill_complete", "9"]);
  });

  it("acks a backfill task and does nothing when Postgres is off", async () => {
    const pg = installFakePostgres();
    const d1 = fakeSearchD1({ rows: [messageRow] });
    const send = vi.fn();
    const env = {
      ...consumerEnv(),
      DB: d1.db,
      PG: pg.binding,
      POSTGRES_ENABLED: "0",
      BACKGROUND_TASKS: successfulQueue(send),
    };

    const message = await consume(createSearchBackfillTask("9"), env);

    expect(message.ack).toHaveBeenCalledOnce();
    expect(d1.calls).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    expect(pg.factory).not.toHaveBeenCalled();
  });

  it("retries a backfill task when Postgres fails", async () => {
    const pg = installFakePostgres(() => {
      throw new Error("pg down");
    });
    const d1 = fakeSearchD1({ rows: [messageRow] });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const message = await consume(createSearchBackfillTask("9"), {
      ...consumerEnv(),
      DB: d1.db,
      PG: pg.binding,
      ...ON,
    });

    expect(message.retry).toHaveBeenCalledOnce();
  });

  describe("scheduleSearchIndex", () => {
    const runtimeEnv = (extra: object) =>
      ({ CACHE: {} as KVNamespace, ...extra }) as Parameters<
        typeof scheduleSearchIndex
      >[0];

    it("skips the queue and every Postgres call when the flag is off, marking dirty for each skip", async () => {
      const pg = installFakePostgres();
      const d1 = fakeSearchD1();
      const send = vi.fn();
      const waitUntil = vi.fn();
      const env = runtimeEnv({
        DB: d1.db,
        PG: pg.binding,
        POSTGRES_ENABLED: "false",
        BACKGROUND_TASKS: successfulQueue(send),
      });

      await scheduleSearchIndex(env, "m1", waitUntil);
      await scheduleSearchIndex(env, "m2", waitUntil);

      expect(send).not.toHaveBeenCalled();
      expect(pg.factory).not.toHaveBeenCalled();
      expect(pg.connectionStringReads).not.toHaveBeenCalled();
      expect(d1.generationBumps()).toHaveLength(2);
    });

    it("marks dirty again after the flag was seen on", async () => {
      const pg = installFakePostgres();
      const d1 = fakeSearchD1();
      const queue = successfulQueue(vi.fn(async () => undefined));
      const base = { DB: d1.db, PG: pg.binding, BACKGROUND_TASKS: queue };

      await scheduleSearchIndex(
        runtimeEnv({ ...base, POSTGRES_ENABLED: "false" }),
        "m1",
      );
      await scheduleSearchIndex(
        runtimeEnv({ ...base, POSTGRES_ENABLED: "true" }),
        "m2",
      );
      await scheduleSearchIndex(
        runtimeEnv({ ...base, POSTGRES_ENABLED: "false" }),
        "m3",
      );

      expect(d1.generationBumps()).toHaveLength(2);
    });

    it("marks nothing without a PG binding (a Preview)", async () => {
      const d1 = fakeSearchD1();
      await scheduleSearchIndex(
        runtimeEnv({ DB: d1.db, POSTGRES_ENABLED: "false" }),
        "m1",
      );
      expect(d1.calls).toHaveLength(0);
    });

    it("marks dirty for every update when there is no queue", async () => {
      const pg = installFakePostgres();
      const d1 = fakeSearchD1();
      const env = runtimeEnv({ DB: d1.db, PG: pg.binding, ...ON });
      await scheduleSearchIndex(env, "m1");
      await scheduleSearchIndex(env, "m2");
      expect(d1.generationBumps()).toHaveLength(2);
      expect(pg.factory).not.toHaveBeenCalled();
    });

    it("sends the task through waitUntil when on", async () => {
      const pg = installFakePostgres();
      const d1 = fakeSearchD1();
      const send = vi.fn(async () => undefined);
      const waitUntil = vi.fn();

      await scheduleSearchIndex(
        runtimeEnv({
          DB: d1.db,
          PG: pg.binding,
          ...ON,
          BACKGROUND_TASKS: successfulQueue(send),
        }),
        "m1",
        waitUntil,
      );

      expect(send).toHaveBeenCalledWith(createSearchIndexTask("m1"), {
        contentType: "json",
      });
      expect(waitUntil).toHaveBeenCalledOnce();
      expect(d1.generationBumps()).toHaveLength(0);
    });

    it("logs and counts a publish failure, and marks the index dirty", async () => {
      const pg = installFakePostgres();
      const d1 = fakeSearchD1();
      const send = vi.fn(async () => {
        throw new Error("queue down");
      });
      const error = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      await expect(
        scheduleSearchIndex(
          runtimeEnv({
            DB: d1.db,
            PG: pg.binding,
            ...ON,
            BACKGROUND_TASKS: successfulQueue(send),
          }),
          "m1",
        ),
      ).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledWith(
        "search.index.publish_failed",
        expect.any(Error),
      );
      expect(d1.generationBumps()).toHaveLength(1);
    });

    it("noteSearchIndexFlagOff does nothing while the flag is on", async () => {
      const pg = installFakePostgres();
      const d1 = fakeSearchD1();
      await noteSearchIndexFlagOff({
        DB: d1.db,
        PG: pg.binding,
        ...ON,
      });
      expect(d1.calls).toHaveLength(0);
    });
  });

  describe("startSearchBackfill", () => {
    const base = () => {
      const pg = installFakePostgres();
      const send = vi.fn(async () => undefined);
      return {
        send,
        pg,
        env: (d1: ReturnType<typeof fakeSearchD1>, extra: object = {}) => ({
          CACHE: {} as KVNamespace,
          DB: d1.db,
          PG: pg.binding,
          ...ON,
          BACKGROUND_TASKS: successfulQueue(send),
          ...extra,
        }),
      };
    };

    it("claims the lock and sends the first page task with the generation", async () => {
      const { send, env } = base();
      const d1 = fakeSearchD1({
        state: { generation: "4", backfill_running_since: "" },
      });

      await expect(startSearchBackfill(env(d1))).resolves.toBe("started");

      expect(send).toHaveBeenCalledWith(createSearchBackfillTask("4"), {
        contentType: "json",
      });
      expect(d1.calls[0]?.sql).toContain(
        "UPDATE search_index_state SET value = ?",
      );
      expect(d1.calls[0]?.binds[2]).toBe("backfill_running_since");
    });

    it("answers running, sending nothing, while a recent backfill holds the lock", async () => {
      const { send, env } = base();
      const d1 = fakeSearchD1({ changes: 0 });
      await expect(startSearchBackfill(env(d1))).resolves.toBe("running");
      expect(send).not.toHaveBeenCalled();
    });

    it("forces past the lock", async () => {
      const { send, env } = base();
      const d1 = fakeSearchD1({ changes: 1 });
      await expect(startSearchBackfill(env(d1), { force: true })).resolves.toBe(
        "started",
      );
      expect(d1.calls[0]?.binds[3]).toBe(1);
      expect(send).toHaveBeenCalledOnce();
    });

    it("is unavailable when off, or without a queue", async () => {
      const { send, env, pg } = base();
      const d1 = fakeSearchD1();
      await expect(
        startSearchBackfill(env(d1, { POSTGRES_ENABLED: "false" })),
      ).resolves.toBe("unavailable");
      await expect(
        startSearchBackfill(env(d1, { BACKGROUND_TASKS: undefined })),
      ).resolves.toBe("unavailable");
      expect(send).not.toHaveBeenCalled();
      expect(d1.calls).toHaveLength(0);
      expect(pg.factory).not.toHaveBeenCalled();
    });

    it("releases the lock when the queue refuses the task", async () => {
      const { send, env } = base();
      send.mockRejectedValue(new Error("queue down"));
      const d1 = fakeSearchD1();
      await expect(startSearchBackfill(env(d1))).rejects.toThrow("queue down");
      expect(d1.calls.at(-1)?.sql).toContain("SET value = ''");
    });
  });
});
