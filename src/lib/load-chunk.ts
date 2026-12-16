/**
 * A dynamic import that fails clearly when a deploy removed its chunk.
 *
 * Vite reports a chunk that failed to load (`vite:preloadError`), and the
 * recovery script (lib/boot-watchdog) always cancels that report so the
 * router never reloads by itself. A cancelled import resolves to nothing
 * instead of rejecting, so a caller would otherwise fail later on a
 * TypeError. Here it throws a ChunkLoadError, which the caller's catch sees
 * on the same path. A rejected import (a network failure) passes through
 * unchanged: the same error, not wrapped.
 *
 * Use it for every `import()` in client code, except one handed straight to
 * lib/recoverable-lazy's `lazy`, which checks for this itself (a test keeps
 * this so).
 */

/** The chunk an import needed is gone: the page needs a reload. */
export class ChunkLoadError extends Error {
  override readonly name = "ChunkLoadError";

  constructor() {
    super("Part of Yap could not load because the app was updated.");
  }
}

export async function loadChunk<T>(load: () => Promise<T>): Promise<T> {
  const module: T | undefined = await load();
  if (module === undefined) throw new ChunkLoadError();
  return module;
}

/**
 * For a preload nothing awaits: `.catch(ignoreChunkLoadError)`. A missing
 * chunk already reached the recovery script, and the surface that needs it
 * reports it again when it loads; any other failure still rejects.
 */
export function ignoreChunkLoadError(error: unknown): void {
  if (!(error instanceof ChunkLoadError)) throw error;
}
