import { Schema } from "effect";
import { describe, it, expect, vi, afterEach } from "vitest";
import { lenientNumber, lenientString } from "../lenient-schema";
import { looseStruct } from "../schema";
import {
  safeFetch,
  readTextCapped,
  readJsonCapped,
  ResponseTooLargeError,
  DEFAULT_FETCH_TIMEOUT_MS,
  readHtmlHead,
  readTextUntil,
} from "../safe-fetch";

/** A body that yields `chunks` and then an endless tail; records cancel. */
function streamingResponse(chunks: string[]) {
  const encoder = new TextEncoder();
  const state = { pulls: 0, cancelled: false };
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulls += 1;
      controller.enqueue(
        encoder.encode(index < chunks.length ? chunks[index++] : "<p>more</p>"),
      );
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { response: new Response(body), state };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("safeFetch", () => {
  it("passes a timeout signal to fetch and preserves init", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("ok"));

    await safeFetch("https://example.com", {
      method: "POST",
      headers: { "x-test": "1" },
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const [, init] = spy.mock.calls[0];
    if (!init) throw new Error("Expected safeFetch to pass request options");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["x-test"]).toBe("1");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal?.aborted).toBe(false);
  });

  it("combines a caller signal with the timeout signal", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("ok"));

    const controller = new AbortController();
    await safeFetch("https://example.com", { signal: controller.signal });

    const [, init] = spy.mock.calls[0];
    const signal = init?.signal as AbortSignal;
    expect(signal.aborted).toBe(false);

    // Aborting the caller signal should abort the combined signal.
    controller.abort(new Error("caller cancelled"));
    expect(signal.aborted).toBe(true);
  });

  it("passes the default timeout signal to fetch", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response());

    await safeFetch("https://example.com");

    expect(DEFAULT_FETCH_TIMEOUT_MS).toBeGreaterThan(0);
    expect(timeout).toHaveBeenCalledWith(DEFAULT_FETCH_TIMEOUT_MS);
    expect(fetch.mock.calls[0][1]?.signal).toBe(timeout.mock.results[0].value);
  });
});

function streamResponse(bytes: Uint8Array, headers?: Record<string, string>) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Emit in small chunks to exercise the incremental cap check.
      const chunkSize = 64;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        controller.enqueue(bytes.slice(i, i + chunkSize));
      }
      controller.close();
    },
  });
  return new Response(stream, { headers });
}

describe("readTextCapped", () => {
  it("reads a normal body fully", async () => {
    const text = "hello world";
    const res = streamResponse(new TextEncoder().encode(text));
    await expect(readTextCapped(res)).resolves.toBe(text);
  });

  it("rejects when Content-Length exceeds the cap", async () => {
    const res = new Response("x", {
      headers: { "content-length": String(999_999_999) },
    });
    await expect(readTextCapped(res, 1024)).rejects.toBeInstanceOf(
      ResponseTooLargeError,
    );
  });

  it("rejects when the streamed body exceeds the cap without Content-Length", async () => {
    const big = new Uint8Array(4096).fill(65);
    const res = streamResponse(big);
    await expect(readTextCapped(res, 1024)).rejects.toBeInstanceOf(
      ResponseTooLargeError,
    );
  });

  it("returns empty string for a null body", async () => {
    const res = new Response(null);
    await expect(readTextCapped(res)).resolves.toBe("");
  });
});

describe("readJsonCapped", () => {
  it("parses JSON within the cap", async () => {
    const payload = { a: 1, b: "two" };
    const res = streamResponse(
      new TextEncoder().encode(JSON.stringify(payload)),
    );
    await expect(readJsonCapped(res, Schema.Unknown)).resolves.toEqual(payload);
  });

  it("propagates the cap to the underlying text read", async () => {
    const big = new Uint8Array(4096).fill(123);
    const res = streamResponse(big);
    await expect(
      readJsonCapped(res, Schema.Unknown, 1024),
    ).rejects.toBeInstanceOf(ResponseTooLargeError);
  });

  it("decodes with the schema and returns a typed value", async () => {
    const Payload = looseStruct({ title: lenientString, views: lenientNumber });
    const res = streamResponse(
      new TextEncoder().encode(
        JSON.stringify({ title: "clip", views: "many", extra: 1 }),
      ),
    );

    const payload = await readJsonCapped(res, Payload);

    expect(payload).toEqual({ title: "clip", extra: 1 });
    expect(payload?.title).toBe("clip");
  });

  it("resolves to undefined when the root does not fit the schema", async () => {
    const Payload = looseStruct({ title: lenientString });

    for (const body of ["null", "[]", "3", '"text"']) {
      const res = streamResponse(new TextEncoder().encode(body));
      await expect(readJsonCapped(res, Payload)).resolves.toBeUndefined();
    }
  });

  it("still rejects text that is not JSON", async () => {
    const res = streamResponse(new TextEncoder().encode("<html>"));
    await expect(
      readJsonCapped(res, looseStruct({ title: lenientString })),
    ).rejects.toBeInstanceOf(SyntaxError);
  });
});

describe("readHtmlHead", () => {
  it("stops at </head> and cancels the rest of the download", async () => {
    const { response, state } = streamingResponse([
      '<html><head><meta property="og:title" content="A"',
      "><title>x</title></he",
      "ad><body>",
    ]);

    const html = await readHtmlHead(response);

    expect(html).toContain('<meta property="og:title" content="A">');
    expect(html).toContain("</he" + "ad>");
    expect(state.cancelled).toBe(true);
    expect(state.pulls).toBeLessThanOrEqual(4);
  });

  it("stops at the byte cap instead of throwing", async () => {
    const { response, state } = streamingResponse(["<html><head>"]);
    const html = await readHtmlHead(response, 64);
    expect(html.length).toBeGreaterThanOrEqual(64);
    expect(html.length).toBeLessThan(200);
    expect(state.cancelled).toBe(true);
  });

  it("returns the whole body when it ends before the head does", async () => {
    const html = await readHtmlHead(new Response("<title>t</title>"));
    expect(html).toBe("<title>t</title>");
  });
});

describe("readTextUntil", () => {
  it("decodes multi-byte characters split across chunks", async () => {
    const bytes = new TextEncoder().encode("café done");
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 4));
        controller.enqueue(bytes.slice(4));
        controller.close();
      },
    });
    const text = await readTextUntil(
      new Response(body),
      (t) => t.includes("done"),
      1024,
    );
    expect(text).toBe("café done");
  });
});
