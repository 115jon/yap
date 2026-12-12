// React Scan for `vite dev`, standing in for "virtual:dev-react-scan" (see
// vite.config.ts). It must be imported before react-dom: React Scan installs
// the devtools hook that react-dom registers with while it is evaluated, so a
// later import finds React already running and attaches to nothing.
import { scan } from "react-scan";

/**
 * React Scan's toolbar is a dev aid for a desk browser. On a phone (dev
 * previews through a door) it collapses to a ">" tab on the left edge that
 * reads as part of the composer, so touch screens skip it.
 */
export function startReactScan(): void {
  if (
    window.location.pathname.startsWith("/ui-fixtures") ||
    !window.matchMedia("(pointer: fine)").matches
  ) {
    return;
  }
  scan({ enabled: true });
}
