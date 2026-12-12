/**
 * The boot watchdog: a tiny inline script in the document head that recovers
 * the page when the client entry never runs.
 *
 * Right after a deploy the HTML a visitor holds can name entry assets the new
 * build no longer serves. The import 404s, no app code runs, and the loading
 * splash stays up forever. Nothing in the app can handle that (a
 * `vite:preloadError` handler is app code too), so this script runs before
 * anything else and watches from outside.
 *
 * It fires when, before the entry sets `window.__yapBooted` (markBooted):
 *   - a `<script type=module>` or `<link rel=modulepreload>` under /assets/
 *     fails to load (the `error` event does not bubble, so it listens in the
 *     capture phase),
 *   - the entry's dynamic `import()` is rejected (an `unhandledrejection`
 *     whose message mentions an import: the entry is an inline
 *     `import("/assets/...")`, which raises no element error), or
 *   - the page finished loading but the entry never ran: checked 15 s after
 *     the script started, or 5 s after the load event when the page was still
 *     loading at 15 s. A slow network or a throttled background tab keeps
 *     loading, so time alone never reloads a page that is still making
 *     progress; the two error paths above recover real failures at once.
 *
 * Then, once per build and tab session (the sessionStorage key carries the
 * build id), it reloads to fetch fresh HTML. If it already did, or storage is
 * blocked, a reload could loop, so it shows an alert with a Reload button
 * instead. The entry hides that alert again if it does boot late.
 *
 * The script below is the minified form of this readable source. Keep the two
 * in step; the tests run the minified one.
 *
 *   (function () {
 *     var key = "yap-boot-reload:" + BUILD_ID;
 *     var done;
 *     function fail() {
 *       if (done || window.__yapBooted) return;
 *       done = 1;
 *       try {
 *         if (sessionStorage[key]) throw 0; // already reloaded once
 *         sessionStorage[key] = 1;
 *         location.reload();
 *       } catch (e) {
 *         // Reloaded already, or storage is blocked: ask instead of looping.
 *         // (The alert is in the document, hidden; see __root.tsx.)
 *         document.getElementById("yap-boot").hidden = false;
 *       }
 *     }
 *     function onEvent(e) {
 *       var t = e.target;
 *       var url = t && (t.src || t.href);
 *       if (
 *         // A failed module script or modulepreload under /assets/ ("module"
 *         // is in both the script type and the link rel).
 *         (url && /\/assets\//.test(url) && /module/.test(t.type + t.rel)) ||
 *         // The entry's own import() rejecting.
 *         /import/i.test((e.reason || 0).message)
 *       )
 *         fail();
 *     }
 *     addEventListener("error", onEvent, true); // capture: errors don't bubble
 *     addEventListener("unhandledrejection", onEvent);
 *     setTimeout(function () {
 *       // Still loading (slow network, background tab): wait for load.
 *       document.readyState == "complete"
 *         ? fail()
 *         : addEventListener("load", function () { setTimeout(fail, 5000); });
 *     }, 15000);
 *   })();
 */

declare global {
  interface Window {
    /** Set by the client entry once it has run; the watchdog checks it. */
    __yapBooted?: 1;
  }
}

/**
 * The alert the watchdog reveals. The root document renders it hidden (so the
 * script stays small), with an inline `onclick` because nothing of the app is
 * running when it shows.
 */
export const BOOT_ALERT_ID = "yap-boot";
export const BOOT_ALERT_STYLE = {
  position: "fixed",
  inset: 0,
  zIndex: 9,
  padding: "40vh 1em",
  background: "#111",
  color: "#eee",
  textAlign: "center",
} as const;
export const BOOT_ALERT_HTML =
  'Yap could not load.<button onclick="location.reload()" style="display:block;margin:1em auto 0;padding:.5em 1em;border:1px solid;font:inherit;color:inherit;background:none">Reload</button>';

/**
 * The inline script for one build. `buildId` names the build in the
 * sessionStorage key, so each deploy earns its own single reload.
 */
export function bootWatchdogScript(buildId: string): string {
  const id = buildId.replace(/[^\w.-]/g, "") || "dev";
  return (
    `!function(){var k="yap-boot-reload:${id}",d,f=function(){` +
    `if(d||window.__yapBooted)return;d=1;` +
    `try{if(sessionStorage[k])throw 0;sessionStorage[k]=1;location.reload()}` +
    `catch(e){(document.getElementById("${BOOT_ALERT_ID}")||0).hidden=0}},` +
    `h=function(e){var t=e.target,u=t&&(t.src||t.href);` +
    `(u&&/\\/assets\\//.test(u)&&/module/.test(t.type+t.rel)||/import/i.test((e.reason||0).message))&&f()};` +
    `addEventListener("error",h,!0);addEventListener("unhandledrejection",h);` +
    `setTimeout(function(){document.readyState=="complete"?f():addEventListener("load",function(){setTimeout(f,5e3)})},15e3)}()`
  );
}

/**
 * Tells the watchdog the entry ran: call it as soon as the client has what it
 * needs to hydrate. Also hides the alert if it already showed.
 */
export function markBooted(): void {
  window.__yapBooted = 1;
  const alert = document.getElementById(BOOT_ALERT_ID);
  if (alert) alert.hidden = true;
}
