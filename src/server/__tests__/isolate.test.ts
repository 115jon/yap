import { beforeEach, describe, expect, it, vi } from "vitest";

describe("isolateTiming", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("is cold for the first request an isolate serves, warm after", async () => {
    const { isolateTiming, noteIsolateRequest } =
      await import("@/server/isolate");

    noteIsolateRequest();
    expect(isolateTiming()).toBe('isolate;desc="cold"');
    noteIsolateRequest();
    expect(isolateTiming()).toBe('isolate;desc="warm"');
    expect(isolateTiming()).toBe('isolate;desc="warm"');
  });
});
