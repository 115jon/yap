/**
 * React's `lazy`, for every lazy surface of the app (a test keeps bare
 * `React.lazy` out of src).
 *
 * A deploy can remove a chunk that a tab left open still needs. React.lazy
 * would then throw to the route's error page, which unmounts the chat and
 * ends a voice call. Here the failed surface renders a small "Reload to
 * finish loading" button instead, and the failure goes to the deploy recovery
 * script (lib/boot-watchdog): outside a call that reloads the page within its
 * budget, behind its overlay; in a call it asks first (lib/call-reload) and
 * reloads when the call ends.
 *
 * It reaches both only through `window` (`__yapRecover` from the head script,
 * `__yapReloadRequest` from the voice code once loaded), never by import: this
 * module is in the entry chunk and the voice code is not (a test checks it).
 * Without the head script a failure only shows the button.
 *
 * Route components the router splits off load through the router's own lazy
 * helper, not this one (code outside the generated route tree may not call it:
 * the same test checks). That helper reloads the page by itself when an import
 * rejects with a missing module, outside the budget and through a call. It
 * never sees one: every split import goes through Vite's preload, whose
 * failure report the recovery script always cancels, so the import resolves
 * empty and the route shows its error page, while the script takes the failure
 * (in a call it asks first; otherwise it reloads within its budget). A call
 * runs only on /chat/$ and /room/$slug, whose route components have loaded by
 * the time it is up, so a failed route chunk is always another page's: the
 * navigation to it unmounts the call's page, which ends the call, and the
 * page then reloads.
 */
import { lazy as reactLazy, type ComponentType } from "react";

/**
 * The button: the voice code asks first when a call is up and reloads
 * otherwise. Without the voice code there is no call, so it reloads.
 */
function reloadToFinish(): void {
  if (window.__yapReloadRequest) window.__yapReloadRequest();
  else window.location.reload();
}

function ReloadToFinish() {
  return (
    <button
      type="button"
      onClick={reloadToFinish}
      style={{
        font: "inherit",
        fontSize: 13,
        margin: 8,
        padding: "6px 12px",
        borderRadius: 8,
        border: "1px solid var(--color-line-strong, #555)",
        background: "none",
        color: "inherit",
        cursor: "pointer",
      }}
    >
      Reload to finish loading
    </button>
  );
}

/** Hands the failure to the recovery script and stands in for the surface. */
function failed<T>(): { default: T } {
  try {
    if (typeof window !== "undefined") window.__yapRecover?.();
  } catch {
    // Recovery is best effort; the button still stands in for the surface.
  }
  return { default: ReloadToFinish as unknown as T };
}

/**
 * `loaded`: the surface if a preload already brought it in. It then renders
 * at once instead of suspending for a tick, which would show the fallback.
 */
export function lazy<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  loaded?: () => T | undefined,
) {
  return reactLazy(() => {
    const ready = loaded?.();
    // React reads a thenable that answers at once as already resolved.
    if (ready)
      return {
        then: (resolve: (module: { default: T }) => void) =>
          resolve({ default: ready }),
      } as unknown as Promise<{ default: T }>;
    return load().then(
      // Vite resolves to nothing when its report of the failure was cancelled.
      (module) => (module?.default ? module : failed<T>()),
      () => failed<T>(),
    );
  });
}
