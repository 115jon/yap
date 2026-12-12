import { beforeEach, describe, expect, it, vi } from "vitest";

describe("isolateTiming", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("is cold for the first invocation an isolate serves, warm after", async () => {
    const { isolateTiming, noteIsolateRequest } =
      await import("@/server/isolate");

    noteIsolateRequest();
    expect(isolateTiming()).toBe('isolate;desc="cold"');
    noteIsolateRequest();
    expect(isolateTiming()).toBe('isolate;desc="warm"');
    expect(isolateTiming()).toBe('isolate;desc="warm"');
  });

  it("hands back the label the invocation found, however many follow", async () => {
    const { isolateLabel, noteIsolateRequest } =
      await import("@/server/isolate");

    expect(noteIsolateRequest()).toBe("cold");
    expect(noteIsolateRequest()).toBe("warm");
    expect(noteIsolateRequest()).toBe("warm");
    expect(isolateLabel()).toBe("warm");
  });

  it("is warm for a request that follows a scheduled or queue invocation", async () => {
    const { isolateTiming, noteIsolateRequest } =
      await import("@/server/isolate");

    // The cron or queue handler counts first, then a request arrives.
    noteIsolateRequest();
    noteIsolateRequest();
    expect(isolateTiming()).toBe('isolate;desc="warm"');
  });

  it("keeps the label read at request start when later invocations count", async () => {
    const { isolateTiming, noteIsolateRequest } =
      await import("@/server/isolate");

    noteIsolateRequest();
    const atStart = isolateTiming();
    noteIsolateRequest();
    expect(atStart).toBe('isolate;desc="cold"');
    expect(isolateTiming()).toBe('isolate;desc="warm"');
  });
});
