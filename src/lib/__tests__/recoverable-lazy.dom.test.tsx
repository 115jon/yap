// @vitest-environment jsdom

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Suspense, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BOOT_ALERT_HTML,
  BOOT_ALERT_ID,
  bootWatchdogScript,
  RECOVERY_KEY,
} from "@/lib/boot-watchdog";
import {
  CALL_RELOAD_NOTICE_ID,
  holdReloadDuringCall,
  type CallPhaseSource,
} from "@/lib/call-reload";
import { lazy } from "@/lib/recoverable-lazy";

type Listener = Parameters<typeof globalThis.addEventListener>;
let listeners: Listener[] = [];
let reload: ReturnType<typeof vi.fn>;
let timers: { mock: { results: { type: string; value: unknown }[] } };

/** The recovery script, as the browser runs it, with a stand-in location. */
function startRecovery() {
  reload = vi.fn();
  new Function("location", "sessionStorage", bootWatchdogScript())(
    { reload },
    window.sessionStorage,
  );
  window.__yapBooted = 1;
}

function fakeSession(phase: string) {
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
  return session;
}

/** A chunk a deploy removed: the import rejects, as the browser's would. */
const missingChunk = () =>
  Promise.reject(
    new TypeError(
      "Failed to fetch dynamically imported module: /assets/Gone-Ab12Cd34.js",
    ),
  );

/** Stands in for the chat tree: ends the call when it unmounts. */
function CallTree({
  session,
  children,
}: {
  session: ReturnType<typeof fakeSession>;
  children: ReactNode;
}) {
  useEffect(() => () => session.move("idle"), [session]);
  return <Suspense fallback={<p>loading</p>}>{children}</Suspense>;
}

beforeEach(() => {
  // The recovery script's timers (its 15 s boot check, a waiting reload) must
  // not fire into a later test.
  timers = vi.spyOn(globalThis, "setTimeout");
  window.sessionStorage.clear();
  delete window.__yapBooted;
  delete window.__yapCallHold;
  delete window.__yapRecover;
  document.body.innerHTML = `<div id="${BOOT_ALERT_ID}" hidden>${BOOT_ALERT_HTML}</div>`;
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
  cleanup();
  for (const result of timers.mock.results) {
    if (result.type === "return") {
      clearTimeout(result.value as ReturnType<typeof setTimeout>);
    }
  }
  vi.restoreAllMocks();
  for (const args of listeners) globalThis.removeEventListener(...args);
  document.getElementById(CALL_RELOAD_NOTICE_ID)?.remove();
});

describe("a lazy surface whose chunk is gone", () => {
  it("keeps a call up: no teardown, no reload, the notice and a placeholder", async () => {
    const session = fakeSession("joined");
    holdReloadDuringCall(session);
    startRecovery();
    const teardown = vi.spyOn(session, "move");
    const Broken = lazy(missingChunk);

    render(
      <CallTree session={session}>
        <p>chat</p>
        <Broken />
      </CallTree>,
    );

    expect(
      await screen.findByRole("button", { name: "Reload to finish loading" }),
    ).toBeTruthy();
    expect(screen.getByText("chat")).toBeTruthy();
    expect(teardown).not.toHaveBeenCalled();
    expect(session.phase).toBe("joined");
    const notice = document.getElementById(CALL_RELOAD_NOTICE_ID);
    expect(notice?.textContent).toContain("drops your call");
    await act(() => new Promise((resolve) => setTimeout(resolve, 1_200)));
    expect(reload).not.toHaveBeenCalled();
    expect(document.getElementById(BOOT_ALERT_ID)?.hidden).toBe(true);

    // The placeholder asks again rather than dropping the call.
    notice?.remove();
    screen.getByRole("button", { name: "Reload to finish loading" }).click();
    expect(document.getElementById(CALL_RELOAD_NOTICE_ID)).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();

    // The page reloads once the call has ended.
    session.move("idle");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("outside a call, reloads within the budget behind the overlay", async () => {
    startRecovery();
    const Broken = lazy(missingChunk);
    render(
      <Suspense fallback={null}>
        <Broken />
      </Suspense>,
    );
    expect(
      await screen.findByRole("button", { name: "Reload to finish loading" }),
    ).toBeTruthy();
    const overlay = document.getElementById(BOOT_ALERT_ID)!;
    expect(overlay.hidden).toBe(false);
    expect(overlay.textContent).toContain("Yap was just updated");
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1), {
      timeout: 3_000,
    });
  });

  it("treats a module Vite resolved to nothing as a failure", async () => {
    startRecovery();
    const Broken = lazy(
      () =>
        Promise.resolve(undefined) as unknown as Promise<{
          default: () => null;
        }>,
    );
    render(
      <Suspense fallback={null}>
        <Broken />
      </Suspense>,
    );
    expect(
      await screen.findByRole("button", { name: "Reload to finish loading" }),
    ).toBeTruthy();
    expect(document.getElementById(BOOT_ALERT_ID)?.hidden).toBe(false);
  });

  it("still shows the placeholder when recovery throws", async () => {
    window.__yapRecover = vi.fn(() => {
      throw new Error("recovery broke");
    });
    const Broken = lazy(missingChunk);
    render(
      <Suspense fallback={null}>
        <p>chat</p>
        <Broken />
      </Suspense>,
    );
    expect(
      await screen.findByRole("button", { name: "Reload to finish loading" }),
    ).toBeTruthy();
    expect(screen.getByText("chat")).toBeTruthy();
    expect(window.__yapRecover).toHaveBeenCalledTimes(1);
  });

  it("without the head script, only shows the placeholder", async () => {
    // A voice hold is set, but the recovery script never ran (a test page,
    // or the script was blocked): nothing reloads, nothing throws.
    const hold = vi.fn(() => true);
    window.__yapCallHold = hold;
    expect(window.__yapRecover).toBeUndefined();
    const Broken = lazy(missingChunk);
    render(
      <Suspense fallback={null}>
        <p>chat</p>
        <Broken />
      </Suspense>,
    );
    expect(
      await screen.findByRole("button", { name: "Reload to finish loading" }),
    ).toBeTruthy();
    expect(screen.getByText("chat")).toBeTruthy();
    expect(hold).not.toHaveBeenCalled();
    expect(document.getElementById(BOOT_ALERT_ID)?.hidden).toBe(true);
    expect(document.getElementById(CALL_RELOAD_NOTICE_ID)).toBeNull();
  });

  it("renders the surface when its chunk loads", async () => {
    startRecovery();
    const Fine = lazy(async () => ({ default: () => <p>surface</p> }));
    render(
      <Suspense fallback={null}>
        <Fine />
      </Suspense>,
    );
    expect(await screen.findByText("surface")).toBeTruthy();
    expect(document.getElementById(BOOT_ALERT_ID)?.hidden).toBe(true);
  });

  it("renders a surface a preload already brought in without its fallback", () => {
    const load = vi.fn(async () => ({ default: () => <p>surface</p> }));
    const Preloaded = lazy(load, () => () => <p>surface</p>);
    render(
      <Suspense fallback={<p>loading</p>}>
        <Preloaded />
      </Suspense>,
    );
    expect(screen.getByText("surface")).toBeTruthy();
    expect(screen.queryByText("loading")).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
});

/**
 * Vite's preload wrapper, which every split import goes through in the build:
 * a failed import is reported as `vite:preloadError` and resolves empty when
 * the report is cancelled.
 */
function vitePreload(load: () => Promise<unknown>) {
  return () =>
    load().catch((error: unknown) => {
      const event = new Event("vite:preloadError", { cancelable: true });
      Object.assign(event, { payload: error });
      window.dispatchEvent(event);
      if (!event.defaultPrevented) throw error;
      return undefined;
    });
}

/**
 * A router shaped like the app's: the root only renders an Outlet, and the
 * call lives inside a route component (/chat stands in for /chat/$ and
 * /room/$slug, whose voice hosts end the call when they unmount). /gone is a
 * split route component whose chunk a deploy removed.
 */
function routerWithMissingRoute(session?: ReturnType<typeof fakeSession>) {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const home = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <p>home</p>,
  });
  const chat = createRoute({
    getParentRoute: () => rootRoute,
    path: "/chat",
    component: function CallHost() {
      useEffect(() => {
        if (!session) return;
        // As useVoiceChannel does; leaving the page sends the leave, and the
        // session is idle once it is out.
        holdReloadDuringCall(session);
        return () => {
          session.move("leaving");
          session.move("idle");
        };
      }, [session]);
      return <p>in the call</p>;
    },
  });
  const gone = createRoute({
    getParentRoute: () => rootRoute,
    path: "/gone",
    // The plugin's split: lazyRouteComponent(importer, "component").
    component: lazyRouteComponent(
      vitePreload(missingChunk) as () => Promise<{ component: () => null }>,
      "component",
    ),
    errorComponent: () => <p>route error</p>,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([home, chat, gone]),
    history: createMemoryHistory({ initialEntries: [session ? "/chat" : "/"] }),
  });
}

/** sessionStorage keys the router's lazy loader sets before it reloads. */
function routerReloadKeys(): string[] {
  return Object.keys(window.sessionStorage).filter((key) =>
    key.startsWith("tanstack_router_reload:"),
  );
}

describe("a route whose chunk is gone", () => {
  it("from a call's page, asks first and reloads once leaving the page ends the call", async () => {
    startRecovery();
    const session = fakeSession("joined");
    const phaseAtReload: string[] = [];
    reload.mockImplementation(() => phaseAtReload.push(session.phase));
    const router = routerWithMissingRoute(session);
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("in the call")).toBeTruthy();
    // A client navigation, as a link makes one.
    await act(async () => router.history.push("/gone"));
    expect(await screen.findByText("route error")).toBeTruthy();
    expect(screen.queryByText("in the call")).toBeNull();
    expect(routerReloadKeys()).toEqual([]);
    expect(document.getElementById(CALL_RELOAD_NOTICE_ID)).not.toBeNull();
    expect(document.getElementById(BOOT_ALERT_ID)!.hidden).toBe(true);
    // The failure came while the call was up; the reload waited for its end.
    expect(phaseAtReload).toEqual(["idle"]);
  });

  it("outside a call, reloads once within the budget", async () => {
    startRecovery();
    const router = routerWithMissingRoute();
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("home")).toBeTruthy();
    await act(async () => router.history.push("/gone"));
    expect(await screen.findByText("route error")).toBeTruthy();
    expect(routerReloadKeys()).toEqual([]);
    expect(document.getElementById(BOOT_ALERT_ID)!.textContent).toContain(
      "Yap was just updated",
    );
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1), {
      timeout: 3_000,
    });
    expect(
      JSON.parse(window.sessionStorage.getItem(RECOVERY_KEY)!),
    ).toMatchObject({ n: 1 });
  });

  it("outside a call, does not reload once the budget is spent", async () => {
    const start = Date.now() - 180_000;
    window.sessionStorage.setItem(
      RECOVERY_KEY,
      JSON.stringify({ f: start, n: 9, l: start }),
    );
    startRecovery();
    const router = routerWithMissingRoute();
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("home")).toBeTruthy();
    await act(async () => router.history.push("/gone"));
    expect(await screen.findByText("route error")).toBeTruthy();
    expect(routerReloadKeys()).toEqual([]);
    expect(document.getElementById(BOOT_ALERT_ID)!.textContent).toContain(
      "Yap could not load.",
    );
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("lazy surfaces", () => {
  // Dev-only fixture pages may use React's lazy directly.
  const ALLOWED = new Set([
    "src/lib/recoverable-lazy.tsx",
    "src/routes/ui-fixtures.tsx",
  ]);
  const ALLOWED_DIRS = ["src/components/dev/"];
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../..",
  );

  function sources(dir: string): string[] {
    return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(
      (entry) => {
        const rel = `${dir}/${entry.name}`;
        // Test harnesses beside the tests never ship: no chunks to load.
        if (entry.isDirectory())
          return entry.name === "__tests__" ? [] : sources(rel);
        return /\.(ts|tsx)$/.test(entry.name) &&
          !/\.test\.tsx?$/.test(entry.name)
          ? [rel]
          : [];
      },
    );
  }

  /** Files `file` imports statically (type-only imports left out). */
  function staticImports(file: string): string[] {
    const text = readFileSync(path.join(root, file), "utf8");
    const specs = [
      ...text.matchAll(
        /^\s*(?:import|export)\s+(?!type\s)(?:[^;'"]*?\sfrom\s+)?["']([^"']+)["']/gm,
      ),
    ].map((match) => match[1] ?? "");
    return specs.flatMap((spec) => {
      const base = spec.startsWith("@/")
        ? path.join("src", spec.slice(2))
        : spec.startsWith(".")
          ? path.join(path.dirname(file), spec)
          : null;
      if (!base) return [];
      const found = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
        .map((ext) => (base + ext).split(path.sep).join("/"))
        .find((candidate) => {
          const full = path.join(root, candidate);
          return existsSync(full) && /\.(ts|tsx)$/.test(candidate);
        });
      return found ? [found] : [];
    });
  }

  it("keep the voice code out of the entry chunk", () => {
    // The wrapper and the entry's own lazy surface load with the entry; the
    // reload notice belongs to the voice code and is reached through window.
    const seen = new Set<string>();
    const queue = [
      "src/lib/recoverable-lazy.tsx",
      "src/components/DeferredToaster.tsx",
    ];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      queue.push(...staticImports(file));
    }
    expect(seen.has("src/lib/recoverable-lazy.tsx")).toBe(true);
    expect([...seen]).not.toContain("src/lib/call-reload.ts");
  });

  /**
   * Whether `text` reaches React's lazy, or the router's lazy loader, by any
   * route this test knows.
   */
  function usesBareLazy(text: string): boolean {
    const namedFromReact = [
      ...text.matchAll(
        /(?:import|export)\s+[^;]*?\{([^}]*)\}\s*from\s*["']react["']/g,
      ),
    ].some((match) => /(^|[\s,])lazy([\s,]|$)/.test(match[1] ?? ""));
    return (
      namedFromReact ||
      // export * from "react" passes lazy on too.
      /export\s*\*\s*from\s*["']react["']/.test(text) ||
      // React.lazy, or lazy called on any namespace or object.
      /\bReact\s*\.\s*lazy\b/.test(text) ||
      /\.\s*lazy\s*\(/.test(text) ||
      // const { lazy } = React (or any other object).
      /\{[^{}]*\blazy\b[^{}]*\}\s*=[^=>]/.test(text) ||
      // The router's lazy loader reloads by itself on a missing module. Route
      // components reach it only through the route tree's code splitting,
      // whose imports Vite's preload wraps (see lib/recoverable-lazy).
      /\blazyRouteComponent\b/.test(text)
    );
  }

  it("catches every way to reach React's lazy", () => {
    for (const text of [
      'import { lazy } from "react";',
      'import React, { Suspense, lazy as later } from "react";',
      "const Panel = React.lazy(() => import('./Panel'));",
      "const Panel = R.lazy(load);",
      "const { Suspense, lazy } = React;",
      'export { lazy } from "react";',
      'export { lazy as reactLazy } from "react";',
      'export * from "react";',
      'import { lazyRouteComponent } from "@tanstack/react-router";',
      "component: lazyRouteComponent(() => import('./Chat'), 'Chat'),",
    ]) {
      expect(usesBareLazy(text), text).toBe(true);
    }
    for (const text of [
      'import { lazy } from "@/lib/recoverable-lazy";',
      "const lazyPanel = lazy(() => import('./Panel'));",
      "if (a.lazyLoaded) run();",
    ]) {
      expect(usesBareLazy(text), text).toBe(false);
    }
  });

  /** Every source file of the app and its packages, tests left out. */
  function allSources(): string[] {
    const dirs = [
      "src",
      ...readdirSync(path.join(root, "packages"), { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() &&
            existsSync(path.join(root, "packages", entry.name, "src")),
        )
        .map((entry) => `packages/${entry.name}/src`),
    ];
    expect(dirs.length).toBeGreaterThan(1);
    return dirs.flatMap(sources);
  }

  it("all go through lib/recoverable-lazy, never React's lazy", () => {
    const bare = allSources().filter((file) => {
      if (ALLOWED.has(file) || ALLOWED_DIRS.some((d) => file.startsWith(d))) {
        return false;
      }
      return usesBareLazy(readFileSync(path.join(root, file), "utf8"));
    });
    expect(
      bare,
      "These files reach React's lazy or the router's lazyRouteComponent. " +
        "Use lazy from @/lib/recoverable-lazy, and leave route components to " +
        "the router's code splitting. The match is loose: z.lazy( or a " +
        "router .lazy( match too. If the use is legitimate, add the file to " +
        "ALLOWED with the reason.",
    ).toEqual([]);
  });

  // Code that never runs in the browser: its imports are not chunks.
  const SERVER_DIRS = [
    "src/server/",
    "src/services/",
    "src/routes/api/",
    "src/lib/ytdlp/",
    // Test setup, never shipped.
    "src/test/",
  ];
  const SERVER_FILES = new Set([
    // Request auth for the API routes.
    "src/lib/api-helpers.ts",
    // The queue consumer.
    "src/lib/background-tasks.ts",
    // The profile board's production wiring (imports cloudflare:workers).
    "src/lib/profile-board-routes.ts",
  ]);
  // Loaded only in development.
  const DEV_ONLY_IMPORTS = new Set(["react-scan", "@/lib/dev-game-activity"]);
  const DEV_ONLY_FILES = new Set(["src/routes/ui-fixtures.tsx"]);

  /** Where `open` (an opening paren) closes. */
  function closingParen(text: string, open: number): number {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) return i;
    }
    return text.length;
  }

  /**
   * Lines of `text` with an `import()` that neither goes through loadChunk
   * nor is handed to lib/recoverable-lazy's `lazy` (which checks for an empty
   * module itself), nor runs on the server (`.handler(...)` of a server
   * function). Types (`typeof import("x")`, `import("x").Name`), comments and
   * dev-only modules do not count.
   */
  function bareImports(text: string): number[] {
    const spans = [
      ...text.matchAll(/\b(?:lazy|loadChunk)\s*\(|\.handler\s*\(/g),
    ].map((match) => [
      match.index,
      closingParen(text, match.index + match[0].length - 1),
    ]);
    const lines: number[] = [];
    for (const match of text.matchAll(/(?<![\w.$])import\s*\(/g)) {
      const at = match.index;
      const line = text.slice(0, at).split("\n").length;
      const source = text.split("\n")[line - 1]!.trim();
      if (source.startsWith("*") || source.startsWith("//")) continue;
      if (/typeof\s*$/.test(text.slice(Math.max(0, at - 10), at))) continue;
      const call = /^import\s*\(\s*["']([^"']+)["']\s*\)\s*(\.\s*\w+)?/.exec(
        text.slice(at, at + 200),
      );
      if (call?.[2] && !/^\.\s*(then|catch|finally)$/.test(call[2])) continue;
      if (call?.[1] && DEV_ONLY_IMPORTS.has(call[1])) continue;
      if (spans.some(([start, end]) => at > start! && at < end!)) continue;
      lines.push(line);
    }
    return lines;
  }

  it("catches an import() that skips loadChunk", () => {
    for (const text of [
      'const { apiPost } = await import("@/lib/api-client");',
      'void import("@/lib/prefetch").then((mod) => mod.run());',
      'Promise.all([import("./a"), loadChunk(() => import("./b"))]);',
    ]) {
      expect(bareImports(text), text).not.toEqual([]);
    }
    for (const text of [
      'const { apiPost } = await loadChunk(() => import("@/lib/api-client"));',
      'const Panel = lazy(() => import("./Panel").then((m) => ({ default: m.P })));',
      'type Api = typeof import("@/lib/api-client");',
      'let mod: import("@/lib/api-client").Api;',
      'const fn = createServerFn().handler(async () => { await import("./db"); });',
      'if (import.meta.env.DEV) void import("react-scan");',
      '// import("./old") is gone',
    ]) {
      expect(bareImports(text), text).toEqual([]);
    }
  });

  it("load client chunks through loadChunk", () => {
    const bare = allSources().flatMap((file) => {
      if (
        SERVER_FILES.has(file) ||
        DEV_ONLY_FILES.has(file) ||
        SERVER_DIRS.some((dir) => file.startsWith(dir)) ||
        ALLOWED_DIRS.some((dir) => file.startsWith(dir))
      ) {
        return [];
      }
      const text = readFileSync(path.join(root, file), "utf8");
      return bareImports(text).map((line) => `${file}:${line}`);
    });
    expect(
      bare,
      "These client import() calls skip loadChunk. After a deploy the import " +
        "can resolve to nothing (the recovery script cancels Vite's report), " +
        'so wrap it: loadChunk(() => import("…")) from @/lib/load-chunk, and ' +
        "for a preload nothing awaits, add .catch(ignoreChunkLoadError). An " +
        "import handed straight to lazy() from @/lib/recoverable-lazy needs " +
        "nothing. Server-only or dev-only code goes in SERVER_FILES, " +
        "SERVER_DIRS or DEV_ONLY_IMPORTS with the reason.",
    ).toEqual([]);
  });
});
