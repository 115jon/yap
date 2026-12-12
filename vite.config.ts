import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import path from "path";
import { defineConfig, type Plugin } from "vite";
import killerInstincts from "vite-plugin-killer-instincts";
import { unstable_readConfig } from "wrangler";
import { busyPortHint } from "./tools/vite/busy-port-hint";
import { prefetchManifest } from "./tools/vite/prefetch-manifest";
import {
  describeDevAuth,
  resolveDevAuthTarget,
  selectDevAuthKey,
} from "./src/lib/dev-auth-target";
import { describeBusyDevPort, resolveWebDevPort } from "./src/lib/dev-port";
import { execSync } from "node:child_process";

/**
 * The commit this build is from, for the admin console's "deployed" readout:
 * CI's GITHUB_SHA, else the local checkout's HEAD, else unknown.
 */
function buildCommit(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execSync("git rev-parse HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

const shimDir = path.resolve(import.meta.dirname, "src/shims");
const usePolling = process.env.VITE_USE_POLLING === "true";
const pollingInterval = Number(process.env.VITE_POLLING_INTERVAL ?? "1000");
const ignoredWatchPaths = [
  "**/.git/**",
  "**/.wrangler/**",
  "**/.vite/**",
  "**/.tanstack/**",
  "**/.vinxi/**",
  "**/coverage/**",
  "**/dist/**",
  "**/target/**",
  "**/target-test/**",
  "**/node_modules/**",
  "**/__tests__/**",
  "**/*.test.*",
  "**/*.spec.*",
  "**/*.gz",
  "**/*.log",
  // The native apps (Rust, C++, QML) and their build trees.
  "**/native/**",
  "**/.codex-logs/**",
];

function clientEnvironmentShims(): Plugin {
  return {
    name: "client-environment-shims",
    configResolved(config) {
      const tanstackServerDependencies = [
        "@tanstack/react-start/server",
        "@tanstack/react-start-server",
        "@tanstack/start-server-core",
      ];

      for (const environment of Object.values(config.environments)) {
        if (environment.consumer !== "server") continue;
        environment.optimizeDeps.exclude = [
          ...new Set([
            ...(environment.optimizeDeps.exclude ?? []),
            ...tanstackServerDependencies,
          ]),
        ];
      }
    },
    resolveId(id) {
      // Shim cloudflare:workers ONLY in the client environment
      if (this.environment?.name === "client" && id === "cloudflare:workers") {
        return path.resolve(shimDir, "cloudflare-workers.ts");
      }
    },
  };
}

/**
 * `virtual:dev-react-scan` is React Scan under `vite dev` and an empty module
 * in every build, so the dev tool is never bundled. A static import is needed
 * because React Scan has to evaluate before react-dom.
 */
function devReactScan(command: "build" | "serve"): Plugin {
  const entry = path.resolve(
    import.meta.dirname,
    command === "serve" ? "src/dev/react-scan.ts" : "src/dev/react-scan-off.ts",
  );
  return {
    name: "dev-react-scan",
    enforce: "pre",
    resolveId(id) {
      if (id === "virtual:dev-react-scan") return entry;
    },
  };
}

/**
 * Local dev sign-in (`vite dev` only): RALPH_AUTH=dev (default) or prod
 * picks the Kova app, and its key reaches the client and the worker as one
 * compile-time constant, `import.meta.env.RALPH_DEV_KOVA_KEY`, read first on
 * both sides. A define beats .env.local (client) and .dev.vars / .env
 * (worker), which would otherwise override wrangler vars independently.
 * The worker's `VITE_KOVA_AUTH_PUBLISHABLE_KEY` var is set to the same key
 * too, but a .dev.vars entry still wins there, so code must read the define.
 * `vite build` skips all of this: production keeps wrangler.toml's [vars].
 */
let devAuthLogged = false;
function devAuthKey(): string {
  const target = resolveDevAuthTarget(process.env.RALPH_AUTH);
  const configPath = path.resolve(import.meta.dirname, "wrangler.toml");
  const read = (env?: string) =>
    unstable_readConfig({ config: configPath, env }, { hideWarnings: true })
      .vars?.VITE_KOVA_AUTH_PUBLISHABLE_KEY;
  const key = selectDevAuthKey(target, {
    dev: target === "dev" ? read("mobile-dev") : undefined,
    prod: target === "prod" ? read() : undefined,
  });
  if (!devAuthLogged) {
    devAuthLogged = true;
    console.info(describeDevAuth(target));
  }
  return key;
}

export default defineConfig(({ command, isPreview }) => {
  const kovaKey = command === "serve" && !isPreview ? devAuthKey() : null;
  return {
    define: {
      "import.meta.env.YAP_BUILD_COMMIT": JSON.stringify(buildCommit()),
      "import.meta.env.YAP_BUILT_AT": JSON.stringify(new Date().toISOString()),
      ...(kovaKey
        ? { "import.meta.env.RALPH_DEV_KOVA_KEY": JSON.stringify(kovaKey) }
        : {}),
    },
    server: {
      host: "0.0.0.0",
      // RALPH_DEV_PORT moves it off 5173; never a silent fallback, because
      // Kova dev sign-in only accepts 5173 (see src/lib/dev-port.ts).
      port: resolveWebDevPort(process.env.RALPH_DEV_PORT),
      strictPort: true,
      hmr: {
        protocol: "ws",
        host: "localhost",
      },
      watch: {
        usePolling,
        interval: usePolling ? pollingInterval : undefined,
        // Polling is much slower on large Windows workspaces; keep it opt-in.
        ignored: ignoredWatchPaths,
      },
      fs: {
        strict: false,
      },
    },
    build: {
      // Never inline fonts as data: URLs: the document CSP's font-src is
      // 'self' + Google Fonts, so inlined @fontsource subsets (Fredoka,
      // Press Start 2P) were blocked. Other assets keep the default limit.
      assetsInlineLimit: (filePath: string) =>
        /\.(?:woff2?|ttf|otf|eot)(?:$|\?)/i.test(filePath) ? false : undefined,
    },
    plugins: [
      // Before killerInstincts, which fails on a busy port first.
      busyPortHint((port) => describeBusyDevPort("web", port)),
      killerInstincts({ autoKill: true }),
      tanstackStart({
        srcDirectory: "src",
        router: {
          routesDirectory: "routes",
          generatedRouteTree: "routeTree.gen.ts",
        },
        // The Worker uploads every chunk its bundle holds, and a cold start
        // pays for their size, so the signed-in shell (the /chat route is
        // `ssr: "data-only"`: the browser alone renders it) stays out of the
        // server build. Denied imports become empty stubs there; nothing the
        // server renders may reach these files.
        importProtection: {
          // Only the production build mocks; dev (TanStack defaults it to
          // "mock") must fail loudly if the server ever reaches these files.
          behavior: { dev: "error", build: "mock" },
          server: {
            files: [
              "**/components/chat/ChatLayout.tsx",
              "**/components/chat/ChatPageClient.tsx",
              "**/components/RoomVoiceView.tsx",
              "**/components/profile-board/ProfilePanel.tsx",
            ],
          },
        },
      }),
      cloudflare({
        config:
          command === "serve"
            ? {
                ...(kovaKey
                  ? { vars: { VITE_KOVA_AUTH_PUBLISHABLE_KEY: kovaKey } }
                  : {}),
                migrations: [
                  {
                    tag: "v1-local",
                    new_sqlite_classes: [
                      "RootMeetingRoom",
                      "RootVoiceRoom",
                      "RootRateLimiterDO",
                    ],
                  },
                ],
              }
            : undefined,
        viteEnvironment: { name: "ssr" },
      }),
      clientEnvironmentShims(),
      devReactScan(command),
      // Chunks to fetch at idle after load, by what the visitor does next
      // (read by src/lib/prefetch.ts; see docs/performance.md).
      prefetchManifest({
        chat: ["src/routes/chat.tsx?tsr-split"],
        "sign-in": ["src/routes/sign-in.tsx?tsr-split"],
        room: ["src/routes/room.$slug.tsx?tsr-split"],
        "room-voice": ["src/components/RoomVoiceView.tsx"],
      }),
      viteReact(),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "src"),
        "use-sync-external-store/shim/with-selector": path.resolve(
          shimDir,
          "use-sync-external-store-with-selector.ts",
        ),
        "use-sync-external-store/shim/index.js": path.resolve(
          shimDir,
          "use-sync-external-store.ts",
        ),
        "use-sync-external-store/shim": path.resolve(
          shimDir,
          "use-sync-external-store.ts",
        ),
        "use-sync-external-store/with-selector.js": path.resolve(
          shimDir,
          "use-sync-external-store-with-selector.ts",
        ),
        "use-sync-external-store/with-selector": path.resolve(
          shimDir,
          "use-sync-external-store-with-selector.ts",
        ),
        "use-sync-external-store": path.resolve(
          shimDir,
          "use-sync-external-store.ts",
        ),
      },
    },
  };
});
