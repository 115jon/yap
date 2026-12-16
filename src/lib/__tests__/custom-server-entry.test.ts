import { describe, expect, it, vi } from "vitest";

const consumeBackgroundTaskBatch = vi.hoisted(() =>
  vi.fn(async () => undefined),
);
const retryR2Cleanup = vi.hoisted(() => vi.fn(async () => undefined));
const cleanupStalePendingUploads = vi.hoisted(() =>
  vi.fn(async () => ({ aborted: 0 })),
);
const retryMessagePostprocessing = vi.hoisted(() =>
  vi.fn(async () => undefined),
);
const pruneSettledMessagePostprocessingJobs = vi.hoisted(() =>
  vi.fn(async () => 0),
);
const runCollectiblesCatalogCron = vi.hoisted(() =>
  vi.fn(async () => ({
    source: "yapper" as const,
    categories: [],
    items: [],
    syncedAt: "2026-07-22T00:00:00.000Z",
  })),
);
const runDeadlockAssetSync = vi.hoisted(() =>
  vi.fn(async () => ({ version: 1, refreshed: false, mirrored: [] })),
);
const purgeDueAccountDeletions = vi.hoisted(() =>
  vi.fn(async () => ({ purged: 0, failed: 0, held: 0 })),
);
const runDeadlockCron = vi.hoisted(() =>
  vi.fn(async () => ({ added: 0, dropped: 0, fetched: 0 })),
);
const tanStackHandler = vi.hoisted(() =>
  vi.fn(
    async () =>
      new Response("<html><body>fallback</body></html>", {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
  ),
);
const handlePartyTracksProxyRequest = vi.hoisted(() =>
  vi.fn(async () => Response.json({ proxied: true })),
);

const noteIsolateRequest = vi.hoisted(() => vi.fn());

vi.mock("@/server/isolate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/isolate")>()),
  noteIsolateRequest,
}));

vi.mock("@tanstack/react-start/server", () => ({
  createStartHandler: vi.fn(() => tanStackHandler),
  defaultStreamHandler: vi.fn(),
}));

vi.mock("@/lib/ytdlp/http", () => ({
  handleYtDlpRequest: vi.fn(async () => null),
}));

vi.mock("@/lib/ytdlp/upstream", () => ({
  syncYtDlpUpstream: vi.fn(async () => undefined),
}));

vi.mock("../../../realtime/meeting-room", () => ({
  MeetingRoom: class {},
}));

vi.mock("../../../realtime/rate-limiter-do", () => ({
  RateLimiterDO: class {},
}));

vi.mock("../../../realtime/revocation-registry-do", () => ({
  RevocationRegistry: class {},
}));

vi.mock("../../../realtime/voice-room", () => ({
  VoiceRoom: class {},
}));

vi.mock("../../../realtime/partytracks-proxy", () => ({
  handlePartyTracksProxyRequest,
}));

vi.mock("../../../src/lib/background-tasks", () => ({
  consumeBackgroundTaskBatch,
  pruneSettledMessagePostprocessingJobs,
  retryMessagePostprocessing,
}));

vi.mock("../../../src/services/r2-cleanup.service", () => ({
  retryR2Cleanup,
}));

vi.mock("../../../src/services/multipart-upload.service", () => ({
  cleanupStalePendingUploads,
}));

vi.mock("../../../src/services/account-deletion.service", () => ({
  purgeDueAccountDeletions,
}));
vi.mock("../../../src/services/deadlock/runtime", () => ({
  runDeadlockAssetSync,
  runDeadlockCron,
}));
vi.mock("../../../src/lib/collectibles-catalog", () => ({
  COLLECTIBLES_SYNC_CRON: "17 * * * *",
  runCollectiblesCatalogCron,
}));

import {
  buildSocketTicketProtocols,
  issueSocketTicket,
} from "@/lib/voice/socket-ticket";
import server from "../../../custom-server-entry";
import { SOUNDBOARD_MEDIA_RATE_LIMIT } from "../../../realtime/rate-limiter";

describe("custom server PartyTracks routing", () => {
  it("routes channel PartyTracks requests before the application handler", async () => {
    handlePartyTracksProxyRequest.mockClear();
    tanStackHandler.mockClear();
    const request = new Request(
      "https://meet.test/api/channels/room-one/partytracks/sessions/new",
      { method: "POST" },
    );
    const env = {
      CALLS_APP_ID: "app",
      CALLS_APP_SECRET: "secret",
    } as Parameters<typeof server.fetch>[1];
    const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;

    const response = await server.fetch(request, env, ctx);

    await expect(response.json()).resolves.toEqual({ proxied: true });
    expect(handlePartyTracksProxyRequest).toHaveBeenCalledWith(request, env);
    expect(tanStackHandler).not.toHaveBeenCalled();
  });
});

describe("custom server session liveness entries", () => {
  it("answers 404 for the entry path and never reaches the application", async () => {
    tanStackHandler.mockClear();
    const env = {} as Parameters<typeof server.fetch>[1];
    const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;

    for (const path of [
      "/__session-live/v2/session/session-1",
      "/__session-live/",
    ]) {
      const response = await server.fetch(
        new Request(`https://meet.test${path}`),
        env,
        ctx,
      );
      expect(response.status).toBe(404);
      await expect(response.text()).resolves.toBe("Not found");
    }
    expect(tanStackHandler).not.toHaveBeenCalled();
  });
});

describe("custom server carried assets", () => {
  const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;
  const stored = new Map([
    [
      "assets/Chat-Ab12Cd34.js",
      { text: "export const old = 1;", contentType: "text/javascript" },
    ],
  ]);
  const fakeBucket = (objects: typeof stored) => ({
    get: vi.fn(async (key: string) => {
      const object = objects.get(key);
      if (!object) return null;
      return {
        body: new Response(object.text).body,
        httpEtag: '"etag-1"',
        httpMetadata: { contentType: object.contentType },
      };
    }),
    head: vi.fn(async (key: string) => {
      const object = objects.get(key);
      return object
        ? {
            httpEtag: '"etag-1"',
            httpMetadata: { contentType: object.contentType },
          }
        : null;
    }),
  });
  const bucket = fakeBucket(stored);
  // The attachments bucket holds the same key: it must never be read.
  const attachments = fakeBucket(
    new Map([
      [
        "assets/Chat-Ab12Cd34.js",
        { text: "user upload", contentType: "text/javascript" },
      ],
      [
        "carried-assets/assets/Chat-Ab12Cd34.js",
        { text: "user upload", contentType: "text/javascript" },
      ],
    ]),
  );
  type Env = Parameters<typeof server.fetch>[1];
  const env = {
    CARRIED_ASSETS: bucket,
    BUCKET: attachments,
  } as unknown as Env;

  const expectPlain404 = async (response: Response) => {
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    await expect(response.text()).resolves.toBe("Not found");
  };

  it("serves an earlier build's file the current build lacks, immutable", async () => {
    tanStackHandler.mockClear();
    const response = await server.fetch(
      new Request("https://meet.test/assets/Chat-Ab12Cd34.js"),
      env,
      ctx,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(response.headers.get("Content-Type")).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(response.headers.get("ETag")).toBe('"etag-1"');
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    await expect(response.text()).resolves.toBe("export const old = 1;");
    expect(bucket.get).toHaveBeenCalledWith("assets/Chat-Ab12Cd34.js");
    expect(tanStackHandler).not.toHaveBeenCalled();
  });

  it("takes the content type from the name, never from stored metadata", async () => {
    const objects = new Map([
      [
        "assets/Chat-Ab12Cd34.js",
        { text: "export const old = 1;", contentType: "text/html" },
      ],
      ["assets/style-Ab12Cd34.css", { text: "a{}", contentType: "text/html" }],
      ["assets/font-Ab12Cd34.woff", { text: "font", contentType: "text/html" }],
      [
        "assets/logo-Ab12Cd34.svg",
        { text: "<svg/>", contentType: "image/svg+xml" },
      ],
    ]);
    const tricked = {
      CARRIED_ASSETS: fakeBucket(objects),
    } as unknown as Env;
    const typeOf = async (path: string) =>
      (
        await server.fetch(
          new Request(`https://meet.test${path}`),
          tricked,
          ctx,
        )
      ).headers.get("Content-Type");
    expect(await typeOf("/assets/Chat-Ab12Cd34.js")).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(await typeOf("/assets/style-Ab12Cd34.css")).toBe(
      "text/css; charset=utf-8",
    );
    expect(await typeOf("/assets/font-Ab12Cd34.woff")).toBe("font/woff");
    expect(await typeOf("/assets/logo-Ab12Cd34.svg")).toBe(
      "application/octet-stream",
    );
  });

  it("answers HEAD without a body", async () => {
    const response = await server.fetch(
      new Request("https://meet.test/assets/Chat-Ab12Cd34.js", {
        method: "HEAD",
      }),
      env,
      ctx,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("immutable");
    await expect(response.text()).resolves.toBe("");
  });

  it("reads only the carried-assets bucket, never the attachments bucket", async () => {
    for (const path of [
      "/assets/Chat-Ab12Cd34.js",
      "/assets/Gone-Zz99Yy88.js",
    ]) {
      await server.fetch(new Request(`https://meet.test${path}`), env, ctx);
      await server.fetch(
        new Request(`https://meet.test${path}`, { method: "HEAD" }),
        env,
        ctx,
      );
    }
    // With only the attachments bucket bound, nothing is served from it.
    const onlyAttachments = { BUCKET: attachments } as unknown as Env;
    await expectPlain404(
      await server.fetch(
        new Request("https://meet.test/assets/Chat-Ab12Cd34.js"),
        onlyAttachments,
        ctx,
      ),
    );
    expect(attachments.get).not.toHaveBeenCalled();
    expect(attachments.head).not.toHaveBeenCalled();
  });

  it("answers a plain 404 when the binding is missing", async () => {
    tanStackHandler.mockClear();
    await expectPlain404(
      await server.fetch(
        new Request("https://meet.test/assets/Chat-Ab12Cd34.js"),
        {} as Env,
        ctx,
      ),
    );
    expect(tanStackHandler).not.toHaveBeenCalled();
  });

  it("answers a plain 404 when nothing is stored, the read fails, or the name is not a build file", async () => {
    bucket.get.mockClear();
    tanStackHandler.mockClear();
    await expectPlain404(
      await server.fetch(
        new Request("https://meet.test/assets/Gone-Zz99Yy88.js"),
        env,
        ctx,
      ),
    );
    expect(bucket.get).toHaveBeenCalledTimes(1);
    for (const path of ["/assets/index.html", "/assets/sub/main-Dki8OQg4.js"]) {
      await expectPlain404(
        await server.fetch(new Request(`https://meet.test${path}`), env, ctx),
      );
    }
    await expectPlain404(
      await server.fetch(
        new Request("https://meet.test/assets/Chat-Ab12Cd34.js", {
          method: "POST",
        }),
        env,
        ctx,
      ),
    );
    expect(bucket.get).toHaveBeenCalledTimes(1);

    const failing = {
      CARRIED_ASSETS: {
        get: vi.fn(async () => {
          throw new Error("read failed");
        }),
      },
    } as unknown as Env;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expectPlain404(
      await server.fetch(
        new Request("https://meet.test/assets/Chat-Ab12Cd34.js"),
        failing,
        ctx,
      ),
    );
    warn.mockRestore();
    expect(tanStackHandler).not.toHaveBeenCalled();
  });
});

describe("custom server soundboard media rate limiting", () => {
  it("returns 429 after the aggregate requester and route threshold", async () => {
    const ctx = {
      waitUntil: vi.fn(),
    } as unknown as ExecutionContext;
    const env = {} as Parameters<typeof server.fetch>[1];

    for (let i = 0; i < SOUNDBOARD_MEDIA_RATE_LIMIT.limit; i += 1) {
      const response = await server.fetch(
        new Request(
          `https://meet.test/api/soundboard/uploads/rotating-${i}?cap=cap-${i}`,
          { headers: { "CF-Connecting-IP": "1.2.3.4" } },
        ),
        env,
        ctx,
      );
      expect(response.status).toBe(200);
    }

    const response = await server.fetch(
      new Request(
        "https://meet.test/api/soundboard/uploads/rotating-next?cap=cap-next",
        { headers: { "CF-Connecting-IP": "1.2.3.4" } },
      ),
      env,
      ctx,
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBeTruthy();
  });

  it("wires Queue batches to the background task consumer", async () => {
    consumeBackgroundTaskBatch.mockClear();
    const batch = {
      queue: "ralph-meet-background-tasks",
      messages: [],
    } as unknown as MessageBatch<unknown>;
    const env = {
      DB: {},
      BUCKET: {},
      MEETING_ROOM: {},
    } as Parameters<typeof server.queue>[1];

    await server.queue(batch, env, {} as ExecutionContext);

    expect(consumeBackgroundTaskBatch).toHaveBeenCalledWith(batch, {
      DB: env.DB,
      BUCKET: env.BUCKET,
      MEETING_ROOM: env.MEETING_ROOM,
    });
  });

  it("counts Queue and scheduled invocations toward the isolate's warmth", async () => {
    noteIsolateRequest.mockClear();
    const env = { DB: {} } as Parameters<typeof server.scheduled>[1];
    const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;

    await server.queue(
      { queue: "q", messages: [] } as unknown as MessageBatch<unknown>,
      env,
      ctx,
    );
    expect(noteIsolateRequest).toHaveBeenCalledTimes(1);

    await server.scheduled(
      { cron: "0 */6 * * *" } as ScheduledController,
      env,
      ctx,
    );
    expect(noteIsolateRequest).toHaveBeenCalledTimes(2);
  });

  it("runs maintenance jobs, not the catalog, on the 6-hour cron", async () => {
    runCollectiblesCatalogCron.mockClear();
    retryR2Cleanup.mockClear();
    retryMessagePostprocessing.mockClear();
    cleanupStalePendingUploads.mockClear();
    pruneSettledMessagePostprocessingJobs.mockClear();
    const waitUntil = vi.fn();
    const env = { DB: {} } as Parameters<typeof server.scheduled>[1];

    await server.scheduled(
      { cron: "0 */6 * * *" } as ScheduledController,
      env,
      { waitUntil } as unknown as ExecutionContext,
    );

    expect(runCollectiblesCatalogCron).not.toHaveBeenCalled();
    expect(retryR2Cleanup).toHaveBeenCalledWith(env.DB, undefined);
    expect(retryMessagePostprocessing).toHaveBeenCalledWith(env);
    expect(cleanupStalePendingUploads).toHaveBeenCalledWith(env.DB, undefined);
    // The five above, plus the purge token check (off here: no config).
    expect(waitUntil).toHaveBeenCalledTimes(6);
  });

  it("prunes settled postprocessing jobs on the 6-hour cron only", async () => {
    pruneSettledMessagePostprocessingJobs.mockClear();
    const env = { DB: {} } as Parameters<typeof server.scheduled>[1];
    const run = async (cron: string) => {
      const waitUntil = vi.fn();
      await server.scheduled({ cron } as ScheduledController, env, {
        waitUntil,
      } as unknown as ExecutionContext);
      await Promise.all(waitUntil.mock.calls.map(([work]) => work));
    };

    await run("17 * * * *");
    expect(pruneSettledMessagePostprocessingJobs).not.toHaveBeenCalled();
    await run("0 */6 * * *");
    expect(pruneSettledMessagePostprocessingJobs).toHaveBeenCalledWith(env.DB);
  });

  it("runs the Deadlock stats sweep alone on its 10-minute cron", async () => {
    runDeadlockCron.mockClear();
    runCollectiblesCatalogCron.mockClear();
    const waitUntil = vi.fn();
    const env = { DB: {} } as Parameters<typeof server.scheduled>[1];
    await server.scheduled(
      { cron: "*/10 * * * *" } as ScheduledController,
      env,
      {
        waitUntil,
      } as unknown as ExecutionContext,
    );
    expect(runDeadlockCron).toHaveBeenCalledTimes(1);
    expect(runCollectiblesCatalogCron).not.toHaveBeenCalled();
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });

  it("syncs the catalog on its hourly cron and isolates its failure", async () => {
    runCollectiblesCatalogCron.mockClear();
    runDeadlockCron.mockClear();
    retryMessagePostprocessing.mockClear();
    cleanupStalePendingUploads.mockClear();
    runCollectiblesCatalogCron.mockRejectedValueOnce(new Error("upstream 403"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const waitUntil = vi.fn();
    const env = { DB: {} } as Parameters<typeof server.scheduled>[1];

    await expect(
      server.scheduled({ cron: "17 * * * *" } as ScheduledController, env, {
        waitUntil,
      } as unknown as ExecutionContext),
    ).resolves.toBeUndefined();

    expect(runCollectiblesCatalogCron).toHaveBeenCalledWith(env.DB);
    // The hourly cron also sweeps message postprocessing (embed retries).
    expect(retryMessagePostprocessing).toHaveBeenCalledWith(env);
    // And stale chunked uploads, hourly.
    expect(cleanupStalePendingUploads).toHaveBeenCalledWith(env.DB, undefined);
    // And the Deadlock art mirror (its stats sweep has its own cron).
    expect(runDeadlockAssetSync).toHaveBeenCalled();
    // And accounts past their deletion grace period, hourly.
    expect(purgeDueAccountDeletions).toHaveBeenCalledWith(env.DB, undefined);
    expect(runDeadlockCron).not.toHaveBeenCalled();
    // And the purge token check, hourly.
    expect(waitUntil).toHaveBeenCalledTimes(6);
    const results = await Promise.all(
      waitUntil.mock.calls.map((call) => call[0]),
    );
    expect(results).toContainEqual(
      expect.objectContaining({ ok: false, error: "upstream 403" }),
    );
  });
});

describe("custom server document security headers", () => {
  const env = {} as Parameters<typeof server.fetch>[1];
  const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;

  it("makes browsers revalidate a page that sets no cache policy", async () => {
    const response = await server.fetch(
      new Request("https://meet.test/"),
      env,
      ctx,
    );
    expect(response.headers.get("Cache-Control")).toBe("no-cache");
  });

  it("keeps a page's own cache policy", async () => {
    tanStackHandler.mockResolvedValueOnce(
      new Response("<html>chat</html>", {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      }),
    );
    const response = await server.fetch(
      new Request("https://meet.test/chat"),
      env,
      ctx,
    );
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("leaves the cache policy of non-HTML responses alone", async () => {
    tanStackHandler.mockResolvedValueOnce(
      new Response("{}", { headers: { "Content-Type": "application/json" } }),
    );
    const response = await server.fetch(
      new Request("https://meet.test/manifest.webmanifest"),
      env,
      ctx,
    );
    expect(response.headers.get("Cache-Control")).toBeNull();
  });

  it("adds compatible security headers to HTML fallback responses", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("<html>streamed</html>"));
        controller.close();
      },
    });
    const fallback = new Response(body, {
      status: 201,
      statusText: "Created",
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "X-Preserved": "yes",
      },
    });
    tanStackHandler.mockResolvedValueOnce(fallback);

    const response = await server.fetch(
      new Request("https://meet.test/"),
      env,
      ctx,
    );

    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Created");
    expect(response.headers.get("X-Preserved")).toBe("yes");
    expect(response.headers.get("Content-Security-Policy")).toBe(
      "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self' https: wss: ws: https://auth.115jon.com https://api.github.com https://cloudflareinsights.com; worker-src 'self' blob:; frame-src 'self' https:",
    );
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(response.headers.get("Permissions-Policy")).toBe(
      'camera=(self), microphone=(self), display-capture=(self), fullscreen=(self "https://www.youtube.com" "https://www.youtube-nocookie.com" "https://www.tiktok.com" "https://open.spotify.com"), geolocation=()',
    );
    expect(response.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(response.body).toBe(fallback.body);
    await expect(response.text()).resolves.toBe("<html>streamed</html>");
  });

  it("omits HSTS from HTTP document responses", async () => {
    const fallback = new Response("<html>http</html>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
    tanStackHandler.mockResolvedValueOnce(fallback);

    const response = await server.fetch(
      new Request("http://meet.test/"),
      env,
      ctx,
    );

    expect(response.headers.get("Content-Security-Policy")).toBeTruthy();
    expect(response.headers.get("Strict-Transport-Security")).toBeNull();
  });

  it("does not add document security headers to JSON or non-document responses", async () => {
    const jsonFallback = new Response(JSON.stringify({ ok: true }), {
      headers: { "Content-Type": "application/json" },
    });
    tanStackHandler.mockResolvedValueOnce(jsonFallback);

    const jsonResponse = await server.fetch(
      new Request("https://meet.test/api/example"),
      env,
      ctx,
    );

    expect(jsonResponse).toBe(jsonFallback);
    expect(jsonResponse.headers.get("Content-Security-Policy")).toBeNull();
    expect(jsonResponse.headers.get("X-Frame-Options")).toBeNull();
    expect(jsonResponse.headers.get("Strict-Transport-Security")).toBeNull();

    const assetFallback = new Response("console.log('asset')", {
      headers: { "Content-Type": "application/javascript" },
    });
    tanStackHandler.mockResolvedValueOnce(assetFallback);

    // Not under /assets/: those never reach TanStack (carried assets).
    const assetResponse = await server.fetch(
      new Request("https://meet.test/app.js"),
      env,
      ctx,
    );

    expect(assetResponse).toBe(assetFallback);
    expect(assetResponse.headers.get("Content-Security-Policy")).toBeNull();
    expect(assetResponse.headers.get("X-Content-Type-Options")).toBeNull();
    expect(assetResponse.headers.get("Permissions-Policy")).toBeNull();
  });

  it("leaves no-body fallback responses unchanged", async () => {
    const fallback = new Response(null, {
      status: 204,
      statusText: "No Content",
      headers: { "Content-Type": "text/html", "X-Preserved": "yes" },
    });
    tanStackHandler.mockResolvedValueOnce(fallback);

    const response = await server.fetch(
      new Request("https://meet.test/empty"),
      env,
      ctx,
    );

    expect(response).toBe(fallback);
    expect(response.status).toBe(204);
    expect(response.statusText).toBe("No Content");
    expect(response.body).toBeNull();
    expect(response.headers.get("X-Preserved")).toBe("yes");
    expect(response.headers.get("Content-Security-Policy")).toBeNull();
  });
});

describe("custom server channel ids in socket paths", () => {
  // The room id is the raw path segment, never percent-decoded; the gateway
  // Worker (gateway/worker.ts) does the same, so both paths admit the same
  // sockets. A ticket cannot name an encoded id, so one is refused (401)
  // before any object is touched.
  it("takes the room id raw: %41 is not A", async () => {
    const ticket = await issueSocketTicket(
      {
        accessMode: "authenticated",
        audience: "room",
        expiresAt: Date.now() + 60_000,
        nonce: "nonce-0123456789",
        roomSlug: "A",
        subject: "user-test",
      },
      "main-test-secret",
    );
    const idFromName = vi.fn();
    const env = {
      REALTIME_TICKET_SECRET: "main-test-secret",
      MEETING_ROOM: { idFromName },
    } as unknown as Parameters<typeof server.fetch>[1];
    const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;

    const response = await server.fetch(
      new Request("https://meet.test/api/channels/%41/ws", {
        headers: {
          Upgrade: "websocket",
          Origin: "https://meet.test",
          "Sec-WebSocket-Protocol":
            buildSocketTicketProtocols(ticket).join(", "),
        },
      }),
      env,
      ctx,
    );

    expect(response.status).toBe(401);
    expect(idFromName).not.toHaveBeenCalled();
  });
});
