// @vitest-environment jsdom

import { gzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BOOT_ALERT_HTML,
  BOOT_ALERT_ID,
  BOOT_ALERT_STYLE,
  RECOVERY_KEY,
  bootWatchdogScript,
  markBooted,
} from "@/lib/boot-watchdog";
import {
  CALL_RELOAD_NOTICE_ID,
  holdReloadDuringCall,
  type CallPhaseSource,
} from "@/lib/call-reload";

type Listener = Parameters<typeof globalThis.addEventListener>;

let listeners: Listener[] = [];
let reload: ReturnType<typeof vi.fn>;

/** sessionStorage whose every use throws, as in a locked-down browser. */
const BLOCKED = new Proxy(
  {},
  {
    get() {
      throw new DOMException("denied", "SecurityError");
    },
  },
);

/**
 * Runs the script as the browser would, with `location` and `sessionStorage`
 * swapped for stand-ins (jsdom cannot navigate). `storage` null stands for
 * blocked storage.
 */
function start(storage: Storage | null = window.sessionStorage) {
  reload = vi.fn();
  new Function("location", "sessionStorage", bootWatchdogScript())(
    { reload },
    storage ?? BLOCKED,
  );
}

function assetFails(tag: "script" | "link", url = "/assets/index-abc.js") {
  const el = document.createElement(tag);
  if (tag === "script") {
    el.setAttribute("type", "module");
    el.setAttribute("src", url);
  } else {
    el.setAttribute("rel", "modulepreload");
    el.setAttribute("href", url);
  }
  document.head.appendChild(el);
  el.dispatchEvent(new Event("error"));
}

/** Vite's report of a lazy chunk (or a stylesheet it needs) that failed. */
function preloadError(message = "Failed to fetch dynamically imported module") {
  const event = new Event("vite:preloadError", { cancelable: true });
  Object.assign(event, { payload: new Error(message) });
  window.dispatchEvent(event);
  return event;
}

function alertEl(): HTMLElement {
  return document.getElementById(BOOT_ALERT_ID) as HTMLElement;
}

function budget(): { f: number; n: number; l: number } | null {
  return JSON.parse(window.sessionStorage.getItem(RECOVERY_KEY) ?? "null");
}

/** Every stand-in session, ended after each test (call-reload keeps state). */
const sessions: { move(next: string): void }[] = [];

/** A stand-in voice session whose phase the test moves. */
function fakeSession(phase = "idle") {
  const subscribers = new Set<(phase: string) => void>();
  const session: CallPhaseSource & { phase: string; move(next: string): void } =
    {
      phase,
      subscribe(listener) {
        subscribers.add(listener);
        return () => subscribers.delete(listener);
      },
      move(next) {
        session.phase = next;
        for (const listener of subscribers) listener(next);
      },
    };
  sessions.push(session);
  return session;
}

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  delete window.__yapBooted;
  delete window.__yapCallHold;
  delete window.__yapRecover;
  document.head.innerHTML = "";
  document.body.innerHTML = `<div id="${BOOT_ALERT_ID}" role="alert" hidden>${BOOT_ALERT_HTML}</div>`;
  listeners = [];
  const add = globalThis.addEventListener.bind(globalThis);
  vi.spyOn(globalThis, "addEventListener").mockImplementation(((
    ...args: Listener
  ) => {
    listeners.push(args);
    add(...args);
  }) as typeof globalThis.addEventListener);
});

afterEach(() => {
  for (const session of sessions.splice(0)) session.move("idle");
  vi.restoreAllMocks();
  for (const args of listeners) globalThis.removeEventListener(...args);
  vi.useRealTimers();
});

describe("deploy recovery script", () => {
  it("stays under its size budget", () => {
    const bytes = new TextEncoder().encode(bootWatchdogScript());
    expect(bytes.length).toBeLessThan(2_300);
    // 1200, not 1150, since the script started cancelling every preload
    // report and guarding its own edge cases: the room is for that, not for
    // minifying it by hand any further.
    expect(gzipSync(bytes).length).toBeLessThan(1_200);
  });

  it("reloads after a second when an entry asset fails to load", () => {
    start();
    assetFails("script");
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(false);
    expect(alertEl().getAttribute("role")).toBe("status");
    expect(alertEl().textContent).toContain("Yap was just updated, loading");
    expect(alertEl().querySelector("button")?.hidden).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(budget()).toMatchObject({ n: 1 });
  });

  it("reloads when a modulepreload under /assets/ fails", () => {
    start();
    assetFails("link", "https://yap.example/assets/vendor-abc.js");
    vi.advanceTimersByTime(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads when the entry import is rejected", () => {
    start();
    const event = new Event("unhandledrejection");
    Object.assign(event, {
      reason: new TypeError("Failed to fetch dynamically imported module"),
    });
    window.dispatchEvent(event);
    vi.advanceTimersByTime(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads on a lazy chunk failure after boot and cancels Vite's error", () => {
    start();
    window.__yapBooted = 1;
    const event = preloadError();
    expect(event.defaultPrevented).toBe(true);
    expect(alertEl().hidden).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("ignores failures outside /assets/ and unrelated errors", () => {
    start();
    assetFails("script", "/vendor/analytics.js");
    window.dispatchEvent(new ErrorEvent("error", { message: "boom" }));
    const event = new Event("unhandledrejection");
    Object.assign(event, { reason: new Error("socket closed") });
    window.dispatchEvent(event);
    vi.advanceTimersByTime(14_999);
    expect(reload).not.toHaveBeenCalled();
    expect(budget()).toBeNull();
  });

  it("schedules one reload for a burst of failures", () => {
    start();
    assetFails("script");
    assetFails("link");
    preloadError();
    vi.advanceTimersByTime(14_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(budget()).toMatchObject({ n: 1 });
  });

  it("backs off 1, 2, 4, 8 s then every 15 s, and stops at 3 minutes", () => {
    const first = Date.now();
    const delays: number[] = [];
    // Each page load runs the script again; the budget carries over in
    // sessionStorage.
    for (let page = 0; page < 30; page++) {
      start();
      window.__yapBooted = 1;
      const timeouts = vi.spyOn(globalThis, "setTimeout");
      preloadError();
      const scheduled = timeouts.mock.calls.at(-1)?.[1];
      timeouts.mockRestore();
      const button = alertEl().querySelector("button") as HTMLButtonElement;
      if (!button.hidden) break;
      delays.push(scheduled as number);
      vi.advanceTimersByTime(scheduled as number);
      expect(reload).toHaveBeenCalledTimes(1);
      for (const args of listeners) globalThis.removeEventListener(...args);
      listeners = [];
    }
    expect(delays.slice(0, 6)).toEqual([
      1_000, 2_000, 4_000, 8_000, 15_000, 15_000,
    ]);
    expect(delays.slice(4).every((ms) => ms === 15_000)).toBe(true);
    const spent = Date.now() - first;
    expect(spent).toBeGreaterThanOrEqual(180_000);
    expect(spent).toBeLessThan(180_000 + 15_000);
    // Out of budget: no reload, the message and its button instead.
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().getAttribute("role")).toBe("alertdialog");
    expect(alertEl().getAttribute("aria-modal")).toBe("true");
    expect(alertEl().textContent).toContain("Yap could not load.");
    expect(document.activeElement).toBe(alertEl().querySelector("button"));
    // The button starts a new budget.
    (alertEl().querySelector("button") as HTMLButtonElement).click();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(budget()).toBeNull();
  });

  it("starts a new budget when the last one is old", () => {
    window.sessionStorage.setItem(
      RECOVERY_KEY,
      JSON.stringify({ f: Date.now() - 11 * 60_000, n: 9, l: 0 }),
    );
    start();
    assetFails("script");
    vi.advanceTimersByTime(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(budget()).toMatchObject({ n: 1 });
  });

  it("never loads a failed script again in place", () => {
    const appended = vi.spyOn(Node.prototype, "appendChild");
    start();
    window.__yapBooted = 1;
    const before = document.querySelectorAll("script, link").length;
    appended.mockClear();
    assetFails("link", "/assets/Chat-abc.js");
    preloadError();
    vi.advanceTimersByTime(180_000);
    // Only the test's own failing element was added: no script, no
    // modulepreload and no ?v= / ?retry= copy of the chunk.
    const added = appended.mock.calls.map(([node]) => node as Element);
    expect(added).toHaveLength(1);
    expect(document.querySelectorAll("script, link")).toHaveLength(before + 1);
    expect(document.head.innerHTML).not.toMatch(/[?&](v|retry)=/);
    expect(bootWatchdogScript()).not.toMatch(/import\s*\(/);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does nothing after boot when storage is blocked", () => {
    start(null);
    window.__yapBooted = 1;
    expect(() => preloadError()).not.toThrow();
    expect(() => assetFails("script")).not.toThrow();
    vi.advanceTimersByTime(180_000);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(true);
  });

  it("offers the Reload button, without reloading, when storage is blocked before boot", () => {
    start(null);
    expect(() => assetFails("script")).not.toThrow();
    vi.advanceTimersByTime(180_000);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(false);
    expect(alertEl().querySelector("button")?.hidden).toBe(false);
  });

  it("does nothing on timeout once the app has booted", () => {
    start();
    window.__yapBooted = 1;
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(true);
  });

  it("does not reload when the app boots while a reload waits", () => {
    start();
    vi.advanceTimersByTime(15_000);
    window.__yapBooted = 1;
    vi.advanceTimersByTime(1_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads on timeout when the app never booted", () => {
    start();
    vi.advanceTimersByTime(14_999);
    expect(alertEl().hidden).toBe(true);
    vi.advanceTimersByTime(1);
    expect(alertEl().hidden).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload a page that is still loading at the timeout", () => {
    vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    start();
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(true);
  });

  it("reloads once the page has loaded and the app still has not booted", () => {
    const state = vi
      .spyOn(document, "readyState", "get")
      .mockReturnValue("loading");
    start();
    vi.advanceTimersByTime(15_000);
    state.mockReturnValue("complete");
    window.dispatchEvent(new Event("load"));
    vi.advanceTimersByTime(5_999);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload after load when the app booted meanwhile", () => {
    vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    start();
    vi.advanceTimersByTime(15_000);
    window.__yapBooted = 1;
    window.dispatchEvent(new Event("load"));
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("budget storage", () => {
  it("starts a new budget when the stored one cannot be parsed", () => {
    window.sessionStorage.setItem(RECOVERY_KEY, "{not json");
    start();
    window.__yapBooted = 1;
    expect(preloadError().defaultPrevented).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(budget()).toMatchObject({ n: 1 });
  });

  it("leaves a running app alone when the budget cannot be written, offers Reload before boot", () => {
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
      removeItem: () => {},
    } as unknown as Storage;
    start(full);
    window.__yapBooted = 1;
    // Cancelled all the same, so the router's own loader never reloads.
    expect(preloadError().defaultPrevented).toBe(true);
    vi.advanceTimersByTime(180_000);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(true);

    // Before boot it offers Reload instead.
    for (const args of listeners) globalThis.removeEventListener(...args);
    listeners = [];
    delete window.__yapBooted;
    start(full);
    assetFails("script");
    expect(alertEl().hidden).toBe(false);
    expect(alertEl().textContent).toContain("Yap could not load.");
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("a message before the overlay exists", () => {
  let state: DocumentReadyState = "loading";
  beforeEach(() => {
    state = "loading";
    Object.defineProperty(document, "readyState", {
      configurable: true,
      get: () => state,
    });
  });
  afterEach(() => {
    delete (document as { readyState?: DocumentReadyState }).readyState;
  });

  it("is dropped when the app booted before the overlay was parsed, shown otherwise", () => {
    document.body.innerHTML = "";
    start();
    assetFails("script");
    document.body.innerHTML = `<div id="${BOOT_ALERT_ID}" hidden>${BOOT_ALERT_HTML}</div>`;
    window.__yapBooted = 1;
    state = "interactive";
    document.dispatchEvent(new Event("DOMContentLoaded"));
    window.dispatchEvent(new Event("DOMContentLoaded"));
    expect(alertEl().hidden).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(reload).not.toHaveBeenCalled();

    // Not booted yet: it shows once the overlay is parsed.
    for (const args of listeners) globalThis.removeEventListener(...args);
    listeners = [];
    delete window.__yapBooted;
    window.sessionStorage.clear();
    state = "loading";
    document.body.innerHTML = "";
    start();
    assetFails("script");
    document.body.innerHTML = `<div id="${BOOT_ALERT_ID}" hidden>${BOOT_ALERT_HTML}</div>`;
    state = "interactive";
    window.dispatchEvent(new Event("DOMContentLoaded"));
    expect(alertEl().hidden).toBe(false);
  });
});

describe("the overlay", () => {
  it("sits above everything, a status while loading", () => {
    expect(BOOT_ALERT_STYLE.zIndex).toBe(2147483647);
    start();
    window.__yapBooted = 1;
    preloadError();
    expect(alertEl().hidden).toBe(false);
    expect(alertEl().getAttribute("role")).toBe("status");
    expect(alertEl().hasAttribute("aria-modal")).toBe(false);
    expect(alertEl().querySelector("button")!.hidden).toBe(true);
    expect(document.activeElement).not.toBe(alertEl().querySelector("button"));
  });

  it("turns into a modal dialog with focus on Reload when only that can help", () => {
    start(null);
    vi.advanceTimersByTime(15_000);
    const button = alertEl().querySelector("button")!;
    expect(alertEl().getAttribute("role")).toBe("alertdialog");
    expect(alertEl().getAttribute("aria-modal")).toBe("true");
    expect(button.hidden).toBe(false);
    expect(document.activeElement).toBe(button);
    expect(alertEl().querySelector("p")!.id).toBe("yap-boot-text");
  });

  it("keeps Tab in the dialog: the page under it is inert until it hides", () => {
    const app = document.createElement("main");
    document.body.appendChild(app);
    start(null);
    vi.advanceTimersByTime(15_000);
    expect(alertEl().getAttribute("aria-modal")).toBe("true");
    expect(app.inert).toBe(true);
    expect(alertEl().inert).toBeFalsy();
    markBooted();
    expect(alertEl().hidden).toBe(true);
    expect(app.inert).toBe(false);
  });

  it("makes usable again only what it made inert", () => {
    const app = document.createElement("main");
    const drawer = document.createElement("aside");
    drawer.inert = true;
    document.body.appendChild(app);
    document.body.appendChild(drawer);
    start(null);
    vi.advanceTimersByTime(15_000);
    expect(app.inert).toBe(true);
    markBooted();
    expect(app.inert).toBe(false);
    expect(drawer.inert).toBe(true);
  });
});

describe("offline", () => {
  let online = true;
  beforeEach(() => {
    online = true;
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => online,
    });
  });
  afterEach(() => {
    delete (navigator as { onLine?: boolean }).onLine;
  });

  it("waits for the connection, then reloads within the same budget", () => {
    online = false;
    start();
    window.__yapBooted = 1;
    preloadError();
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(false);
    // Still one reload waiting, not a new one per failure.
    preloadError();
    expect(budget()).toMatchObject({ n: 1 });

    online = true;
    window.dispatchEvent(new Event("online"));
    expect(reload).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("online"));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("asks a call that started while offline before reloading", () => {
    const session = fakeSession("idle");
    holdReloadDuringCall(session);
    online = false;
    start();
    window.__yapBooted = 1;
    preloadError();
    vi.advanceTimersByTime(1_000);
    session.move("joined");
    online = true;
    window.dispatchEvent(new Event("online"));
    expect(reload).not.toHaveBeenCalled();
    expect(document.getElementById(CALL_RELOAD_NOTICE_ID)).not.toBeNull();
    session.move("idle");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("stylesheet recovery", () => {
  function stylesheet(href = "/assets/app-abc.css") {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.appendChild(link);
    return link;
  }

  function current(): HTMLLinkElement {
    return document.head.querySelector(
      'link[rel="stylesheet"]',
    ) as HTMLLinkElement;
  }

  it("loads a failed stylesheet again in place with ?retry=n, never reloading", () => {
    start();
    window.__yapBooted = 1;
    stylesheet().dispatchEvent(new Event("error"));
    expect(alertEl().hidden).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(current().getAttribute("href")).toMatch(
      /\/assets\/app-abc\.css\?retry=1$/,
    );
    current().dispatchEvent(new Event("error"));
    vi.advanceTimersByTime(2_000);
    expect(current().getAttribute("href")).toMatch(/\?retry=2$/);
    expect(document.head.querySelectorAll("link")).toHaveLength(1);
    vi.advanceTimersByTime(180_000);
    expect(reload).not.toHaveBeenCalled();
    expect(budget()).toBeNull();
  });

  it("cancels Vite's report for the stylesheet so the chunk still runs", () => {
    start();
    window.__yapBooted = 1;
    const link = stylesheet("/assets/Chat-abc.css");
    link.dispatchEvent(new Event("error"));
    const event = preloadError(
      "Unable to preload CSS for /assets/Chat-abc.css",
    );
    expect(event.defaultPrevented).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
    expect(current().getAttribute("href")).toMatch(/\?retry=1$/);
  });

  it("gives up on a stylesheet after 3 minutes", () => {
    start();
    window.__yapBooted = 1;
    stylesheet().dispatchEvent(new Event("error"));
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(15_000);
      current().dispatchEvent(new Event("error"));
    }
    const settled = current().getAttribute("href");
    vi.advanceTimersByTime(60_000);
    expect(current().getAttribute("href")).toBe(settled);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("in a voice call", () => {
  it("never reloads by itself; Reload after the call reloads when it ends", () => {
    const session = fakeSession("joined");
    holdReloadDuringCall(session);
    start();
    window.__yapBooted = 1;
    const event = preloadError();
    assetFails("script");
    vi.advanceTimersByTime(180_000);
    expect(reload).not.toHaveBeenCalled();
    // Cancelled, so the router's own loader never reloads through the call.
    expect(event.defaultPrevented).toBe(true);
    expect(alertEl().hidden).toBe(true);
    expect(budget()).toBeNull();

    const notice = document.getElementById(CALL_RELOAD_NOTICE_ID)!;
    expect(notice.getAttribute("role")).toBe("alertdialog");
    const label = document.getElementById(
      notice.getAttribute("aria-labelledby")!,
    );
    expect(label?.textContent).toContain("drops your call");
    expect(notice.style.zIndex).toBe("2147483647");
    const buttons = [...notice.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Reload now",
      "Reload after the call",
    ]);
    // Focus goes to the choice that keeps the call.
    expect(document.activeElement).toBe(buttons[1]);
    buttons[1]!.click();
    expect(reload).not.toHaveBeenCalled();
    expect(notice.textContent).toContain("when your call ends");
    expect(notice.getAttribute("role")).toBe("status");

    session.move("reconnecting");
    session.move("leaving");
    expect(reload).not.toHaveBeenCalled();
    session.move("idle");
    expect(reload).toHaveBeenCalledTimes(1);
    session.move("joined");
    session.move("idle");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("holds an entry failure too, and Reload now reloads at once", () => {
    const session = fakeSession("connecting");
    holdReloadDuringCall(session);
    start();
    assetFails("script");
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
    const notice = document.getElementById(CALL_RELOAD_NOTICE_ID)!;
    (notice.querySelector("button") as HTMLButtonElement).click();
    expect(reload).toHaveBeenCalledTimes(1);
    session.move("idle");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("waits for every call to end", () => {
    const dm = fakeSession("joined");
    const channel = fakeSession("joined");
    holdReloadDuringCall(dm);
    holdReloadDuringCall(channel);
    start();
    window.__yapBooted = 1;
    preloadError();
    dm.move("idle");
    expect(reload).not.toHaveBeenCalled();
    channel.move("idle");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload into a call that started while the reload waited", () => {
    const session = fakeSession("standby");
    holdReloadDuringCall(session);
    start();
    window.__yapBooted = 1;
    preloadError();
    expect(alertEl().hidden).toBe(false);
    // Auto-join connects during the wait.
    session.move("connecting");
    vi.advanceTimersByTime(1_000);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(true);
    expect(document.getElementById(CALL_RELOAD_NOTICE_ID)).not.toBeNull();
    session.move("joined");
    vi.advanceTimersByTime(180_000);
    expect(reload).not.toHaveBeenCalled();
    session.move("idle");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("gives focus back after a choice", () => {
    const send = document.createElement("button");
    document.body.appendChild(send);
    send.focus();
    holdReloadDuringCall(fakeSession("joined"));
    start();
    window.__yapBooted = 1;
    preloadError();
    const notice = document.getElementById(CALL_RELOAD_NOTICE_ID)!;
    expect(notice.getAttribute("role")).toBe("alertdialog");
    const later = notice.querySelectorAll("button")[1]!;
    expect(document.activeElement).toBe(later);
    later.click();
    expect(document.activeElement).toBe(send);
  });

  it.each([
    ["a text field", () => document.createElement("textarea")],
    [
      "a date field",
      () => {
        const date = document.createElement("input");
        date.type = "date";
        return date;
      },
    ],
    [
      "an editable element",
      () => {
        const editor = document.createElement("div");
        editor.setAttribute("contenteditable", "true");
        editor.tabIndex = 0;
        return editor;
      },
    ],
  ])("leaves focus in %s and announces the notice as an alert", (_, make) => {
    const composer = make();
    document.body.appendChild(composer);
    composer.focus();
    holdReloadDuringCall(fakeSession("joined"));
    start();
    window.__yapBooted = 1;
    preloadError();
    const notice = document.getElementById(CALL_RELOAD_NOTICE_ID)!;
    expect(notice.getAttribute("role")).toBe("alert");
    expect(document.activeElement).toBe(composer);
    const later = notice.querySelectorAll("button")[1]!;
    later.focus();
    later.click();
    expect(document.activeElement).toBe(composer);
  });

  it("hands the Reload button's reload to a call that is up", () => {
    start();
    window.__yapBooted = 1;
    window.sessionStorage.setItem(
      RECOVERY_KEY,
      JSON.stringify({ f: Date.now() - 180_000, n: 9, l: Date.now() }),
    );
    preloadError();
    const button = alertEl().querySelector("button")!;
    expect(button.hidden).toBe(false);
    const callHold = vi.fn(() => true);
    window.__yapCallHold = callHold;
    button.click();
    expect(callHold).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(true);
  });

  it("hides the overlay as soon as a call comes up under it", () => {
    const session = fakeSession("standby");
    holdReloadDuringCall(session);
    start();
    window.__yapBooted = 1;
    window.sessionStorage.setItem(
      RECOVERY_KEY,
      JSON.stringify({ f: Date.now() - 180_000, n: 9, l: Date.now() }),
    );
    preloadError();
    expect(alertEl().hidden).toBe(false);
    session.move("connecting");
    expect(alertEl().hidden).toBe(true);
    expect(reload).not.toHaveBeenCalled();
  });

  it("asks a call that came up under the spent overlay, and reloads when it ends", () => {
    const session = fakeSession("standby");
    holdReloadDuringCall(session);
    start();
    window.__yapBooted = 1;
    window.sessionStorage.setItem(
      RECOVERY_KEY,
      JSON.stringify({ f: Date.now() - 180_000, n: 9, l: Date.now() }),
    );
    preloadError();
    expect(alertEl().hidden).toBe(false);
    session.move("connecting");
    expect(document.getElementById(CALL_RELOAD_NOTICE_ID)).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();
    session.move("idle");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("takes focus on a checkbox: only text fields keep it", () => {
    const box = document.createElement("input");
    box.type = "checkbox";
    document.body.appendChild(box);
    box.focus();
    holdReloadDuringCall(fakeSession("joined"));
    start();
    window.__yapBooted = 1;
    preloadError();
    const notice = document.getElementById(CALL_RELOAD_NOTICE_ID)!;
    expect(notice.getAttribute("role")).toBe("alertdialog");
    expect(document.activeElement).toBe(notice.querySelectorAll("button")[1]);
  });

  it("keeps focus in the notice when it is shown again while typing", () => {
    const composer = document.createElement("textarea");
    document.body.appendChild(composer);
    composer.focus();
    holdReloadDuringCall(fakeSession("joined"));
    start();
    window.__yapBooted = 1;
    preloadError();
    document
      .getElementById(CALL_RELOAD_NOTICE_ID)!
      .querySelectorAll("button")[0]!
      .focus();
    window.__yapReloadRequest!();
    const notice = document.getElementById(CALL_RELOAD_NOTICE_ID)!;
    expect(notice.getAttribute("role")).toBe("alert");
    const later = notice.querySelectorAll("button")[1]!;
    expect(document.activeElement).toBe(later);
    later.click();
    expect(document.activeElement).toBe(composer);
  });

  it("recovers as usual when no call is up", () => {
    holdReloadDuringCall(fakeSession("standby"));
    start();
    window.__yapBooted = 1;
    preloadError();
    expect(document.getElementById(CALL_RELOAD_NOTICE_ID)).toBeNull();
    vi.advanceTimersByTime(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("markBooted", () => {
  it("sets the flag and hides a shown message", () => {
    alertEl().hidden = false;
    markBooted();
    expect(window.__yapBooted).toBe(1);
    expect(alertEl().hidden).toBe(true);
  });

  it("ends the budget once the app has stayed up for 30 s", () => {
    window.sessionStorage.setItem(
      RECOVERY_KEY,
      JSON.stringify({ f: Date.now(), n: 3, l: Date.now() }),
    );
    markBooted();
    vi.advanceTimersByTime(29_999);
    expect(budget()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(budget()).toBeNull();
  });

  it("keeps the budget when a failure came after boot", () => {
    window.sessionStorage.setItem(
      RECOVERY_KEY,
      JSON.stringify({ f: Date.now(), n: 3, l: Date.now() }),
    );
    markBooted();
    vi.advanceTimersByTime(20_000);
    window.sessionStorage.setItem(
      RECOVERY_KEY,
      JSON.stringify({ f: Date.now() - 20_000, n: 4, l: Date.now() }),
    );
    vi.advanceTimersByTime(10_000);
    expect(budget()).toMatchObject({ n: 4 });
  });
});
