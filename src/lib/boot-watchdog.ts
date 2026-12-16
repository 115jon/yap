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
 *   - Scripts recover only by reloading the page. A failed module fetch stays
 *     failed for the page's lifetime, and importing it again under another URL
 *     would start a second copy of the app, so nothing is ever re-imported.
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
 *     schedule. It never reloads the page. Vite's report for the same
 *     stylesheet is cancelled so the chunk that wanted it still runs.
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
    __yapRecover?: () => number;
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

const SCRIPT =
  `!function(){var K="${RECOVERY_KEY}",W=window,D=document,timer=0,R=function(){location.reload()},` +
  // 1, 2, 4 and 8 s, then every 15 s.
  `wait=function(n){return n<4?1e3<<n:15e3},` +
  // While the overlay is a modal dialog the page under it is inert, so Tab
  // stays in the dialog.
  `I=function(b,v){for(var c=D.body.children,i=c.length;i--;)c[i]!=b&&(c[i].inert=v)},` +
  `show=function(text,end){var b=D.getElementById("${BOOT_ALERT_ID}");` +
  `if(!b)return D.readyState=="loading"&&addEventListener("DOMContentLoaded",function(){W.__yapBooted||show(text,end)});` +
  `b.firstChild.textContent=text;b.lastChild.hidden=!end;b.setAttribute("role",end?"alertdialog":"status");` +
  `end?b.setAttribute("aria-modal","true"):b.removeAttribute("aria-modal");b.hidden=!1;I(b,!!end);` +
  // The Reload button starts a new budget; a call that came up meanwhile still
  // takes the reload and asks first.
  `b.lastChild.onclick=function(){try{sessionStorage.removeItem(K)}catch(e){}held()||R()};end&&b.lastChild.focus()},` +
  `hide=function(){var b=D.getElementById("${BOOT_ALERT_ID}");b&&!b.hidden&&(b.hidden=!0,I(b,!1))},` +
  // A call is up: it takes the reload and asks first.
  `held=function(){var h=W.__yapCallHold;if(h&&h(R))return hide(),1},` +
  // A script failed: hand it to a call, or reload within the budget.
  `fail=function(){if(timer)return 1;var pre=!W.__yapBooted,now=Date.now(),M="Yap could not load.",s,v;` +
  `if(held())return 2;` +
  // No storage, or it cannot be written: a running app is left alone.
  `try{s=sessionStorage;v=s.getItem(K)}catch(e){return pre&&show(M,1),0}` +
  // An unreadable budget starts a new one.
  `try{v=JSON.parse(v)}catch(e){v=0}if(!v||!v.f||now-v.f>6e5)v={f:now,n:0};` +
  `if(now-v.f>=18e4)return show(M,1),0;` +
  `try{s.setItem(K,JSON.stringify({f:v.f,n:v.n+1,l:now}))}catch(e){return pre&&show(M,1),0}` +
  `show("Yap was just updated, loading\\u2026");` +
  // Offline, a reload would only fail: wait for the connection first.
  `var go=function(){if(pre&&W.__yapBooted)return timer=0;` +
  `if(navigator.onLine===!1)return addEventListener("online",go,{once:!0});` +
  `timer=0;held()||R()};timer=setTimeout(go,wait(v.n));return 1},` +
  // A stylesheet failed: load it again in place.
  `css=function(t){var r=t._yr||{f:Date.now(),n:0};Date.now()-r.f<18e4&&setTimeout(function(){` +
  `var c=t.cloneNode();c._yr={f:r.f,n:++r.n};c.href=t.href.split("?")[0]+"?retry="+r.n;t.replaceWith(c)},wait(r.n))};` +
  `W.__yapRecover=fail;addEventListener("error",function(e){var t=e.target,u=t&&(t.src||t.href);` +
  `u&&/\\/assets\\//.test(u)&&(t.rel=="stylesheet"?css(t):/module/.test(t.type+t.rel)&&fail())},!0);` +
  `addEventListener("unhandledrejection",function(e){W.__yapBooted||/import/i.test((e.reason||0).message)&&fail()});` +
  `addEventListener("vite:preloadError",function(e){(/ CSS /.test((e.payload||0).message)||fail()==1)&&e.preventDefault()});` +
  `setTimeout(function(){var b=function(){W.__yapBooted||fail()};` +
  `D.readyState=="complete"?b():addEventListener("load",function(){setTimeout(b,5e3)})},15e3)}()`;

/** The inline script. The same text for every build and page. */
export function bootWatchdogScript(): string {
  return SCRIPT;
}

/**
 * Hides the overlay if it shows: once the app runs, or when a call comes up
 * under it (lib/call-reload), which then takes any reload still waiting.
 */
export function hideBootAlert(): void {
  const alert = document.getElementById(BOOT_ALERT_ID);
  if (!alert || alert.hidden) return;
  alert.hidden = true;
  for (const child of document.body.children) {
    if (child !== alert && child instanceof HTMLElement) child.inert = false;
  }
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
