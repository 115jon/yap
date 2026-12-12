// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BOOT_ALERT_HTML,
  BOOT_ALERT_ID,
  bootWatchdogScript,
  markBooted,
} from "@/lib/boot-watchdog";

const BUILD = "0123456789ab";
const KEY = `yap-boot-reload:${BUILD}`;

type Listener = Parameters<typeof globalThis.addEventListener>;

let listeners: Listener[] = [];
let reload: ReturnType<typeof vi.fn>;

/**
 * Runs the script as the browser would, with `location` and `sessionStorage`
 * swapped for stand-ins (jsdom cannot navigate). `storage` null stands for
 * blocked storage: reading it throws, as it does in a locked-down browser.
 */
function start(storage: Storage | null = window.sessionStorage) {
  reload = vi.fn();
  const blocked = {};
  Object.defineProperty(blocked, KEY, {
    get() {
      throw new DOMException("denied", "SecurityError");
    },
  });
  new Function("location", "sessionStorage", bootWatchdogScript(BUILD))(
    { reload },
    storage ?? blocked,
  );
}

function entryFails(tag: "script" | "link", url = "/assets/index-abc.js") {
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

function alertEl(): HTMLElement {
  return document.getElementById(BOOT_ALERT_ID) as HTMLElement;
}

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  delete window.__yapBooted;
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
  vi.restoreAllMocks();
  for (const args of listeners) globalThis.removeEventListener(...args);
  vi.useRealTimers();
});

describe("boot watchdog script", () => {
  it("stays under its size budget", () => {
    expect(
      new TextEncoder().encode(bootWatchdogScript(BUILD)).length,
    ).toBeLessThan(600);
  });

  it("reloads once when an entry asset fails to load", () => {
    start();
    entryFails("script");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(KEY)).toBe("1");
    expect(alertEl().hidden).toBe(true);
  });

  it("reloads when a modulepreload under /assets/ fails", () => {
    start();
    entryFails("link", "https://yap.example/assets/vendor-abc.js");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads when the entry import is rejected", () => {
    start();
    const event = new Event("unhandledrejection");
    Object.assign(event, {
      reason: new TypeError("Failed to fetch dynamically imported module"),
    });
    window.dispatchEvent(event);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("ignores failures outside /assets/ and unrelated errors", () => {
    start();
    entryFails("script", "/vendor/analytics.js");
    const css = document.createElement("link");
    css.setAttribute("rel", "stylesheet");
    css.setAttribute("href", "/assets/app.css");
    document.head.appendChild(css);
    css.dispatchEvent(new Event("error"));
    window.dispatchEvent(new ErrorEvent("error", { message: "boom" }));
    const event = new Event("unhandledrejection");
    Object.assign(event, { reason: new Error("socket closed") });
    window.dispatchEvent(event);
    vi.advanceTimersByTime(14_999);
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads once for a burst of failures", () => {
    start();
    entryFails("script");
    entryFails("link");
    entryFails("script", "/assets/other.js");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("shows the message instead of reloading again", () => {
    window.sessionStorage.setItem(KEY, "1");
    start();
    entryFails("script");
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(false);
    expect(alertEl().getAttribute("role")).toBe("alert");
    expect(alertEl().querySelector("button")?.textContent).toBe("Reload");
  });

  it("does not let another build's reload count", () => {
    window.sessionStorage.setItem("yap-boot-reload:other", "1");
    start();
    entryFails("script");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("shows the message when storage is blocked", () => {
    start(null);
    entryFails("script");
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(false);
  });

  it("does nothing on timeout once the app has booted", () => {
    start();
    window.__yapBooted = 1;
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(true);
  });

  it("ignores later failures once the app has booted", () => {
    start();
    window.__yapBooted = 1;
    entryFails("link");
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads on timeout when the app never booted", () => {
    start();
    vi.advanceTimersByTime(14_999);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(KEY)).toBe("1");
  });

  it("shows the message on a second timeout in the same session", () => {
    window.sessionStorage.setItem(KEY, "1");
    start();
    vi.advanceTimersByTime(15_000);
    expect(reload).not.toHaveBeenCalled();
    expect(alertEl().hidden).toBe(false);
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
    vi.advanceTimersByTime(4_999);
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
    vi.advanceTimersByTime(5_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it("strips anything but id characters from the build id", () => {
    const script = bootWatchdogScript('a"</script><b');
    expect(script).toContain('"yap-boot-reload:ascriptb"');
    expect(script).not.toContain("</script>");
  });
});

describe("markBooted", () => {
  it("sets the flag and hides a shown message", () => {
    alertEl().hidden = false;
    markBooted();
    expect(window.__yapBooted).toBe(1);
    expect(alertEl().hidden).toBe(true);
  });
});
