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
import {
  createMessagePostprocessingTask,
  createSearchBackfillTask,
  createSearchIndexTask,
  scheduleSearchIndex,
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

  function searchDb(rows: unknown[] = []) {
    const reads: string[] = [];
    const db = {
      prepare(sql: string) {
        return {
          bind() {
            reads.push(sql);
            return {
              first: async () => rows[0] ?? null,
              all: async () => ({ results: rows }),
            };
          },
        };
      },
    } as unknown as D1Database;
    return { db, reads };
  }

  async function consume(
    body: unknown,
    env: Parameters<typeof consumeBackgroundTaskBatch>[1],
  ) {
    const message = createMessage(body, "search-task");
    await consumeBackgroundTaskBatch(
      {
        queue: "ralph-meet-background-tasks",
        messages: [message],
      } as unknown as MessageBatch<unknown>,
      env,
    );
    return message;
  }

  afterEach(() => setPostgresFactory(null));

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

    expect(parseBackgroundTask(createSearchBackfillTask())).toEqual({
      ok: true,
      value: { version: 1, task: { type: "search.backfill" } },
    });
    const after = { createdAt: "2026-12-01T10:00:00.000Z", id: "m1" };
    expect(parseBackgroundTask(createSearchBackfillTask(after))).toEqual({
      ok: true,
      value: { version: 1, task: { type: "search.backfill", after } },
    });
    expect(
      parseBackgroundTask({
        version: 1,
        task: { type: "search.backfill", after: { createdAt: 5 } },
      }),
    ).toEqual({ ok: false, reason: "malformed-task" });
  });

  it("acks a search.index task and calls nothing when Postgres is off", async () => {
    const pg = installFakePostgres();
    const { db, reads } = searchDb([messageRow]);
    const env = {
      ...consumerEnv(),
      DB: db,
      PG: pg.binding,
      POSTGRES_ENABLED: "false",
    };

    const message = await consume(createSearchIndexTask("m1"), env);

    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    expect(reads).toHaveLength(0);
    expect(pg.factory).not.toHaveBeenCalled();
    expect(pg.connectionStringReads).not.toHaveBeenCalled();
  });

  it("upserts the current row for a search.index task", async () => {
    const pg = installFakePostgres();
    const { db } = searchDb([messageRow]);
    const env = {
      ...consumerEnv(),
      DB: db,
      PG: pg.binding,
    };

    const message = await consume(createSearchIndexTask("m1"), env);

    expect(message.ack).toHaveBeenCalledOnce();
    expect(pg.statements).toHaveLength(1);
    expect(pg.statements[0]?.text).toContain("INSERT INTO yap_search.messages");
  });

  it("deletes the index row when the message no longer exists", async () => {
    const pg = installFakePostgres();
    const { db } = searchDb([]);
    const env = {
      ...consumerEnv(),
      DB: db,
      PG: pg.binding,
    };

    const message = await consume(createSearchIndexTask("gone"), env);

    expect(message.ack).toHaveBeenCalledOnce();
    expect(pg.statements.map((statement) => statement.text)).toEqual([
      expect.stringContaining("DELETE FROM yap_search.messages"),
    ]);
    expect(pg.statements[0]?.values).toEqual(["gone"]);
  });

  it("retries a search.index task when Postgres fails", async () => {
    const pg = installFakePostgres(() => {
      throw new Error("pg down");
    });
    const { db } = searchDb([messageRow]);
    const env = {
      ...consumerEnv(),
      DB: db,
      PG: pg.binding,
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const message = await consume(createSearchIndexTask("m1"), env);

    expect(message.retry).toHaveBeenCalledOnce();
    expect(message.ack).not.toHaveBeenCalled();
  });

  it("queues the next backfill page after a full page", async () => {
    const pg = installFakePostgres();
    const rows = Array.from({ length: 500 }, (_, i) => ({
      ...messageRow,
      id: `m${i}`,
      created_at: `2026-12-01T10:00:00.${String(i).padStart(3, "0")}Z`,
    }));
    const { db } = searchDb(rows);
    const send = vi.fn(async () => undefined);
    const env = {
      ...consumerEnv(),
      DB: db,
      PG: pg.binding,
      BACKGROUND_TASKS: successfulQueue(send),
    };

    const message = await consume(createSearchBackfillTask(), env);

    expect(message.ack).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      createSearchBackfillTask({
        createdAt: "2026-12-01T10:00:00.499Z",
        id: "m499",
      }),
      { contentType: "json" },
    );
    expect(pg.statements).toHaveLength(1);
  });

  it("writes the complete marker after a short backfill page", async () => {
    const pg = installFakePostgres();
    const { db } = searchDb([messageRow]);
    const send = vi.fn(async () => undefined);
    const env = {
      ...consumerEnv(),
      DB: db,
      PG: pg.binding,
      BACKGROUND_TASKS: successfulQueue(send),
    };

    const message = await consume(createSearchBackfillTask(), env);

    expect(message.ack).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(pg.statements.map((statement) => statement.text)).toEqual([
      expect.stringContaining("INSERT INTO yap_search.messages"),
      expect.stringContaining("INSERT INTO yap_search.state"),
    ]);
    expect(pg.statements[1]?.values[0]).toBe("backfill_complete");
  });

  it("acks a backfill task and does nothing when Postgres is off", async () => {
    const pg = installFakePostgres();
    const { db, reads } = searchDb([messageRow]);
    const send = vi.fn();
    const env = {
      ...consumerEnv(),
      DB: db,
      PG: pg.binding,
      POSTGRES_ENABLED: "0",
      BACKGROUND_TASKS: successfulQueue(send),
    };

    const message = await consume(createSearchBackfillTask(), env);

    expect(message.ack).toHaveBeenCalledOnce();
    expect(reads).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    expect(pg.factory).not.toHaveBeenCalled();
  });

  it("retries a backfill task when Postgres fails", async () => {
    const pg = installFakePostgres(() => {
      throw new Error("pg down");
    });
    const { db } = searchDb([messageRow]);
    const env = {
      ...consumerEnv(),
      DB: db,
      PG: pg.binding,
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const message = await consume(createSearchBackfillTask(), env);

    expect(message.retry).toHaveBeenCalledOnce();
  });

  describe("scheduleSearchIndex", () => {
    const runtimeEnv = (extra: object) =>
      ({ CACHE: {} as KVNamespace, ...extra }) as Parameters<
        typeof scheduleSearchIndex
      >[0];

    it("skips everything when Postgres is off", async () => {
      const pg = installFakePostgres();
      const send = vi.fn();
      const waitUntil = vi.fn();

      await scheduleSearchIndex(
        runtimeEnv({
          PG: pg.binding,
          POSTGRES_ENABLED: "false",
          BACKGROUND_TASKS: successfulQueue(send),
        }),
        "m1",
        waitUntil,
      );

      expect(send).not.toHaveBeenCalled();
      expect(waitUntil).not.toHaveBeenCalled();
      expect(pg.connectionStringReads).not.toHaveBeenCalled();
    });

    it("skips without a queue: there is no inline fallback", async () => {
      const pg = installFakePostgres();
      const waitUntil = vi.fn();

      await scheduleSearchIndex(
        runtimeEnv({ PG: pg.binding }),
        "m1",
        waitUntil,
      );

      expect(waitUntil).not.toHaveBeenCalled();
      expect(pg.factory).not.toHaveBeenCalled();
    });

    it("sends the task through waitUntil when on", async () => {
      const pg = installFakePostgres();
      const send = vi.fn(async () => undefined);
      const waitUntil = vi.fn();

      await scheduleSearchIndex(
        runtimeEnv({ PG: pg.binding, BACKGROUND_TASKS: successfulQueue(send) }),
        "m1",
        waitUntil,
      );

      expect(send).toHaveBeenCalledWith(createSearchIndexTask("m1"), {
        contentType: "json",
      });
      expect(waitUntil).toHaveBeenCalledOnce();
    });

    it("logs a publish failure instead of throwing", async () => {
      const pg = installFakePostgres();
      const send = vi.fn(async () => {
        throw new Error("queue down");
      });
      const error = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      await expect(
        scheduleSearchIndex(
          runtimeEnv({
            PG: pg.binding,
            BACKGROUND_TASKS: successfulQueue(send),
          }),
          "m1",
        ),
      ).resolves.toBeUndefined();
      expect(error).toHaveBeenCalled();
    });
  });

  describe("startSearchBackfill", () => {
    it("sends the first page task, or nothing when off", async () => {
      const pg = installFakePostgres();
      const send = vi.fn(async () => undefined);
      const env = {
        CACHE: {} as KVNamespace,
        PG: pg.binding,
        BACKGROUND_TASKS: successfulQueue(send),
      };

      await expect(startSearchBackfill(env)).resolves.toBe(true);
      expect(send).toHaveBeenCalledWith(createSearchBackfillTask(), {
        contentType: "json",
      });

      send.mockClear();
      await expect(
        startSearchBackfill({ ...env, POSTGRES_ENABLED: "false" }),
      ).resolves.toBe(false);
      expect(send).not.toHaveBeenCalled();
    });
  });
});
