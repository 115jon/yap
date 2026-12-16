import { describe, expect, it } from "vitest";

import {
  ChunkLoadError,
  ignoreChunkLoadError,
  loadChunk,
} from "@/lib/load-chunk";

describe("loadChunk", () => {
  it("passes the module through", async () => {
    const module = { answer: 42 };
    await expect(loadChunk(() => Promise.resolve(module))).resolves.toBe(
      module,
    );
  });

  it("throws a ChunkLoadError when the import resolved to nothing", async () => {
    // What Vite's preload gives once the recovery script cancelled its report.
    const failure = await loadChunk(() => Promise.resolve(undefined)).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ChunkLoadError);
    expect((failure as Error).name).toBe("ChunkLoadError");
  });

  it("passes a rejected import's own error through, not wrapped", async () => {
    const network = new TypeError(
      "Failed to fetch dynamically imported module",
    );
    const failure = await loadChunk(() => Promise.reject(network)).catch(
      (error: unknown) => error,
    );
    expect(failure).toBe(network);
  });
});

describe("ignoreChunkLoadError", () => {
  it("swallows only a ChunkLoadError", () => {
    expect(() => ignoreChunkLoadError(new ChunkLoadError())).not.toThrow();
    const network = new TypeError("Failed to fetch");
    expect(() => ignoreChunkLoadError(network)).toThrow(network);
  });
});
