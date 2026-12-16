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
 */
import { lazy as reactLazy, type ComponentType } from "react";

import { requestReload } from "@/lib/call-reload";

function ReloadToFinish() {
  return (
    <button
      type="button"
      onClick={requestReload}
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
  if (typeof window !== "undefined") window.__yapRecover?.();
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
