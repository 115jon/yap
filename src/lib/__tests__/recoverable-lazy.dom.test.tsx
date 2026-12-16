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
 * A router as the route tree builds it: the call lives above the routes, and
 * /gone is a split route component whose chunk a deploy removed.
 */
function routerWithMissingRoute(session?: ReturnType<typeof fakeSession>) {
  const rootRoute = createRootRoute({
    component: function Root() {
      useEffect(() => {
        if (!session) return;
        holdReloadDuringCall(session);
        return () => session.move("idle");
      }, [session]);
      return <Outlet />;
    },
  });
  const home = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <p>home</p>,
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
    routeTree: rootRoute.addChildren([home, gone]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

/** sessionStorage keys the router's lazy loader sets before it reloads. */
function routerReloadKeys(): string[] {
  return Object.keys(window.sessionStorage).filter((key) =>
    key.startsWith("tanstack_router_reload:"),
  );
}

describe("a route whose chunk is gone", () => {
  it("in a call, keeps the call and asks: the router never reloads", async () => {
    startRecovery();
    const session = fakeSession("joined");
    const router = routerWithMissingRoute(session);
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("home")).toBeTruthy();
    // A client navigation, as a link makes one.
    await act(async () => router.history.push("/gone"));
    expect(await screen.findByText("route error")).toBeTruthy();
    expect(routerReloadKeys()).toEqual([]);
    expect(session.phase).toBe("joined");
    expect(document.getElementById(CALL_RELOAD_NOTICE_ID)).not.toBeNull();
    expect(document.getElementById(BOOT_ALERT_ID)!.hidden).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    session.move("idle");
    expect(reload).toHaveBeenCalledTimes(1);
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
        if (entry.isDirectory()) return sources(rel);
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

  it("all go through lib/recoverable-lazy, never React's lazy", () => {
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
    const bare = dirs.flatMap(sources).filter((file) => {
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
});
