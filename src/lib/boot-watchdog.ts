/**
 * Deploy recovery: a tiny inline script in the document head that gets a page
 * going again when a deploy removed the build files it needs.
 *
 * Right after a deploy the HTML a visitor holds can name entry assets the new
 * build no longer serves, and a tab left open across a deploy lazy-loads
 * chunks of its own, older build. Nothing in the app can handle a failed entry
 * (a handler in the entry is app code too), so this script runs before
 * anything else and watches from outside. It is the one recovery mechanism:
 * before the app boots and after.
 *
 * What counts as a failure:
 *   - a `<script type=module>` or `<link rel=modulepreload>` under /assets/
 *     that fails to load (the `error` event does not bubble, so it listens in
 *     the capture phase);
 *   - Vite's `vite:preloadError`: a lazy chunk (or one it needs) failed;
 *   - before boot, the entry's dynamic `import()` rejecting (an
 *     `unhandledrejection` whose message mentions an import: the entry is an
 *     inline `import("/assets/...")`, which raises no element error);
 *   - before boot, the page finished loading but the entry never ran: checked
 *     15 s after the script started, or 5 s after the load event when the page
 *     was still loading at 15 s. A slow network keeps loading, so time alone
 *     never reloads a page that is still making progress;
 *   - a `<link rel=stylesheet>` under /assets/ that fails to load;
 *   - a lazy surface that could not load (lib/recoverable-lazy calls
 *     `window.__yapRecover`; a plain dynamic import may fail without any
 *     event).
 *
 * What it does:
 *   - Scripts recover only by reloading the page. A chunk a deploy removed
 *     stays gone, WebKit keeps a module whose static import failed failed for
 *     the page's lifetime, and importing it again under another URL would
 *     start a second copy of the app, so this script never re-imports.
 *     Reloads follow a budget of 3 minutes from the first failure, waiting 1,
 *     2, 4 and 8 s, then 15 s between tries; each try is a fresh request that
 *     can reach the new build. While the browser is offline a due reload
 *     waits for it to come back online, then goes ahead within the same
 *     budget. Meanwhile the page is covered with "Yap was just
 *     updated, loading…". When the budget is spent it says Yap could not load
 *     and offers a Reload button, which starts a new budget.
 *   - During a voice call it never reloads by itself: when the voice code has
 *     set `window.__yapCallHold` (lib/call-reload) and a call is up, that
 *     takes the failure and asks the user instead. It is asked again right
 *     before a scheduled reload, so a call that started while the reload
 *     waited (auto-join) is never cut; the overlay then gives way to the
 *     call's notice.
 *   - A stylesheet is loaded again in place, under `?retry=n`, on the same
 *     schedule. It never reloads the page.
 *   - Vite's report is always cancelled, for a stylesheet (so the chunk that
 *     wanted it still runs) and for a script (so the import resolves to
 *     nothing instead of rejecting, and the router's own lazy loader never
 *     reloads the page by itself). lib/load-chunk turns that empty module into
 *     an error for callers of `import()`.
 *   - The budget lives in sessionStorage. Without it (blocked, or a read or
 *     write throws) nothing reloads: a running app is left alone, and a page
 *     that never booted shows the message with its Reload button. A budget
 *     that cannot be parsed starts a new one.
 *   - A message held back until the overlay exists is dropped if the app has
 *     booted by then.
 *
 * markBooted ends the budget once the app has run for 30 s without another
 * failure; a budget older than 10 minutes is ignored.
 *
 * The tests run the script text itself (`location` and `sessionStorage` are
 * swapped for stand-ins there). Keep it ES5 and small: it is in every page.
 */

declare global {
  interface Window {
    /** Set by the client entry once it has run; the script checks it. */
    __yapBooted?: 1;
    /**
     * Set by the voice code (lib/call-reload). Called with a reload function
     * when a script failed; returns true when a call is up and it took over.
     */
    __yapCallHold?: (reload: () => void) => boolean;
    /**
     * Set by the script: reports a script that failed to load. Returns 1 when
     * a reload is on its way, 2 when a call took it, 0 when nothing reloads.
     */
    __yapRecover?: (() => number) & {
      /**
       * Hides the overlay and makes the page under it usable again; returns
       * whether it was showing. The script owns that state, so
       * hideBootAlert goes through it.
       */
      h?: () => unknown;
    };
    /**
     * Set by the voice code (lib/call-reload) once it has loaded: the user
     * asked to reload; in a call it asks first, otherwise it reloads.
     */
    __yapReloadRequest?: () => void;
  }
}

/** sessionStorage key of the reload budget: `{ f: first, n: tries, l: last }`. */
export const RECOVERY_KEY = "yap:asset-recovery";

/**
 * The overlay the script reveals. The root document renders it hidden, with
 * the message in the first child and the Reload button last; the script fills
 * in the text and wires the button. While loading it is a status; once only
 * the Reload button can help it is a modal alert dialog, named by its message,
 * with focus on the button, and the rest of the page is inert. It sits above
 * everything, as a direct child of the body.
 */
export const BOOT_ALERT_ID = "yap-boot";
export const BOOT_ALERT_TEXT_ID = "yap-boot-text";
export const BOOT_ALERT_STYLE = {
  position: "fixed",
  inset: 0,
  zIndex: 2147483647,
  padding: "40vh 1em",
  background: "#111",
  color: "#eee",
  textAlign: "center",
} as const;
export const BOOT_ALERT_HTML =
  `<p id="${BOOT_ALERT_TEXT_ID}"></p>` +
  '<button type="button" hidden style="display:block;margin:1em auto 0;padding:.5em 1em;border:1px solid;font:inherit;color:inherit;background:none">Reload</button>';

// One-letter names keep it small: S shows the overlay, H hands a failure to a
// call, F handles a failed script, T is the pending reload, w the wait.
const SCRIPT =
  `!function(){var K="${RECOVERY_KEY}",W=window,D=document,T=0,A=addEventListener.bind(W),R=function(){location.reload()},` +
  // 1, 2, 4 and 8 s, then every 15 s.
  `w=function(n){return n<4?1e3<<n:15e3},` +
  // While the overlay is a modal dialog the page under it is inert, so Tab
  // stays in the dialog. L lists what it made inert, and only that is made
  // usable again. Body children added after that are not inert. Hiding never
  // reads the body, which may not exist yet.
  `L=[],I=function(b,v){var c,i,e;if(v)for(c=D.body.children,i=c.length;i--;)(e=c[i])!=b&&!e.inert&&L.push(e)&&(e.inert=!0);else for(;e=L.pop();)e.inert=!1},` +
  `S=function(text,end){var b=D.getElementById("${BOOT_ALERT_ID}");` +
  `if(!b)return D.readyState=="loading"&&A("DOMContentLoaded",function(){W.__yapBooted||S(text,end)});` +
  `b.firstChild.textContent=text;b.lastChild.hidden=!end;b.setAttribute("role",end?"alertdialog":"status");` +
  `end?b.setAttribute("aria-modal","true"):b.removeAttribute("aria-modal");b.hidden=!1;I(b,end);` +
  // The Reload button starts a new budget; a call that came up meanwhile still
  // takes the reload and asks first.
  `b.lastChild.onclick=function(){try{sessionStorage.removeItem(K)}catch(e){}H()||R()};end&&b.lastChild.focus()},` +
  // Hides the overlay; returns whether it was showing (lib/boot-watchdog's
  // hideBootAlert calls it).
  `hide=function(){var b=D.getElementById("${BOOT_ALERT_ID}"),s=b&&!b.hidden;b&&(b.hidden=!0);I();return s},` +
  // A call is up: it takes the reload and asks first.
  `H=function(){var h=W.__yapCallHold;if(h&&h(R))return hide(),1},` +
  // A script failed: hand it to a call, or reload within the budget.
  `F=function(){if(T)return 1;var pre=!W.__yapBooted,N=Date.now(),M="Yap could not load.",s,v;` +
  `if(H())return 2;` +
  // No storage, or it cannot be read or written: a running app is left
  // alone. An unreadable budget starts a new one.
  `try{s=sessionStorage;v=s.getItem(K);try{v=JSON.parse(v)}catch(e){v=0}if(!v||!v.f||N-v.f>6e5)v={f:N,n:0};` +
  `if(N-v.f>=18e4)return S(M,1),0;` +
  `s.setItem(K,JSON.stringify({f:v.f,n:v.n+1,l:N}))}catch(e){return pre&&S(M,1),0}` +
  `S("Yap was just updated, loading\\u2026");` +
  // Offline, a reload would only fail: wait for the connection first.
  `var go=function(){if(pre&&W.__yapBooted)return T=0;` +
  `if(navigator.onLine===!1)return A("online",go,{once:!0});` +
  `T=0;H()||R()};T=setTimeout(go,w(v.n));return 1},` +
  // A stylesheet failed: load it again in place.
  `css=function(t){var r=t._yr||{f:Date.now(),n:0};Date.now()-r.f<18e4&&setTimeout(function(){` +
  `var c=t.cloneNode();c._yr={f:r.f,n:++r.n};c.href=t.href.split("?")[0]+"?retry="+r.n;t.replaceWith(c)},w(r.n))};` +
  `(W.__yapRecover=F).h=hide;A("error",function(e){var t=e.target,u=t&&(t.src||t.href);` +
  `u&&/\\/assets\\//.test(u)&&(t.rel=="stylesheet"?css(t):/module/.test(t.type+t.rel)&&F())},!0);` +
  `A("unhandledrejection",function(e){W.__yapBooted||/import/i.test((e.reason||0).message)&&F()});` +
  // Vite's report is always cancelled, so the import resolves empty instead of
  // rejecting with a missing module: the router's own lazy loader would then
  // reload the page by itself, outside the budget and through a call. A
  // failed script goes to F; the route shows its error page meanwhile.
  `A("vite:preloadError",function(e){e.preventDefault();/ CSS /.test(e.payload)||F()});` +
  `setTimeout(function(){var b=function(){W.__yapBooted||F()};` +
  `D.readyState=="complete"?b():A("load",function(){setTimeout(b,5e3)})},15e3)}()`;

/** The inline script. The same text for every build and page. */
export function bootWatchdogScript(): string {
  return SCRIPT;
}

/**
 * Hides the overlay if it shows: once the app runs, or when a call comes up
 * under it (lib/call-reload), which then takes any reload still waiting.
 * Returns whether it was showing.
 */
export function hideBootAlert(): boolean {
  const hide = window.__yapRecover?.h;
  if (hide) return Boolean(hide());
  // No recovery script, so nothing made the page inert.
  const alert = document.getElementById(BOOT_ALERT_ID);
  const showing = alert !== null && !alert.hidden;
  if (alert) alert.hidden = true;
  return showing;
}

/** How long the app must run without a failure to end the retry budget. */
const HEALTHY_MS = 30_000;

/**
 * Tells the script the entry ran: call it as soon as the client has what it
 * needs to hydrate. Hides the overlay if it showed, and ends the retry budget
 * once the page has stayed up for a while.
 */
export function markBooted(): void {
  window.__yapBooted = 1;
  hideBootAlert();
  setTimeout(() => {
    try {
      const state = JSON.parse(
        window.sessionStorage.getItem(RECOVERY_KEY) ?? "null",
      ) as { l?: number } | null;
      if (state && !(Date.now() - (state.l ?? 0) < HEALTHY_MS)) {
        window.sessionStorage.removeItem(RECOVERY_KEY);
      }
    } catch {
      // No storage: there is no budget to end.
    }
  }, HEALTHY_MS);
}
