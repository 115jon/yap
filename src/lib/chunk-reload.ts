/**
 * Reload the page once when Vite cannot load a lazy chunk.
 *
 * Assets from the previous build are removed on deploy, so a tab left open
 * across a deploy gets a 404 on its next dynamic import(). Vite reports that
 * as `vite:preloadError` on window. One reload picks up the new build.
 *
 * The reload is guarded by a per-build sessionStorage flag so a chunk that is
 * genuinely missing cannot cause a reload loop. When storage is unavailable
 * there is no way to guard against a loop, so the error is left alone.
 */
const FLAG_PREFIX = "yap:chunk-reload:";

type GuardWindow = Pick<
  Window,
  "addEventListener" | "removeEventListener" | "location" | "sessionStorage"
>;

function readFlag(win: GuardWindow, key: string): boolean | null {
  try {
    return win.sessionStorage.getItem(key) !== null;
  } catch {
    return null;
  }
}

function writeFlag(win: GuardWindow, key: string): boolean {
  try {
    win.sessionStorage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}

/**
 * `buildId` identifies the running build. The default is this module's own
 * URL, which is content-hashed in production; the client entry passes its own
 * URL, which changes whenever any chunk it references changes.
 */
export function installChunkReloadGuard(
  win: GuardWindow = window,
  buildId: string = import.meta.url,
): () => void {
  const key = FLAG_PREFIX + buildId;

  const onPreloadError = (event: Event) => {
    if (readFlag(win, key) !== false) {
      console.warn(
        "Lazy chunk failed to load; not reloading again for this build.",
      );
      return;
    }
    if (!writeFlag(win, key)) {
      console.warn(
        "Lazy chunk failed to load; storage is unavailable, not reloading.",
      );
      return;
    }
    // preventDefault makes the failed import resolve to undefined, so its
    // caller may log a TypeError just before the reload. That is expected.
    event.preventDefault();
    win.location.reload();
  };

  win.addEventListener("vite:preloadError", onPreloadError);
  return () => win.removeEventListener("vite:preloadError", onPreloadError);
}
