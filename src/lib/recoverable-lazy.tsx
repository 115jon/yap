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
 * helper, not this one, and a failure there goes to the route's error page.
 * A call runs only on /chat/$ and /room/$slug, whose route components have
 * loaded by the time it is up, so a route chunk that fails to load cannot take
 * down the page a call is on. The entry's toaster
 * (components/DeferredToaster) also loads without this wrapper, to keep it out
 * of the entry chunk.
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

export function lazy<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
) {
  return reactLazy(() =>
    load().then(
      // Vite resolves to nothing when its report of the failure was cancelled.
      (module) => (module?.default ? module : failed<T>()),
      () => failed<T>(),
    ),
  );
}
