import { markBooted } from "@/lib/boot-watchdog";
import { afterLoadIdle } from "@/lib/idle";
import { ignoreChunkLoadError, loadChunk } from "@/lib/load-chunk";

// A lazy chunk that a deploy removed is recovered by the inline script in the
// document head (lib/boot-watchdog), from before this entry runs.

async function bootstrap() {
  // React Scan's toolbar is a dev aid for a desk browser. On a phone (dev
  // previews through a door) it collapses to a ">" tab on the left edge
  // that reads as part of the composer, so touch screens skip it.
  if (
    import.meta.env.DEV &&
    !window.location.pathname.startsWith("/ui-fixtures") &&
    window.matchMedia("(pointer: fine)").matches
  ) {
    const { scan } = await import("react-scan");
    scan({ enabled: true });
  }

  // A signed-in /chat load needs the media grant before its first render:
  // ask for it now, alongside hydration, instead of after it.
  // The path is checked here so other pages never fetch the chunk.
  const { pathname } = window.location;
  if (pathname === "/chat" || pathname.startsWith("/chat/")) {
    // A missing chunk already reached the recovery script.
    void loadChunk(() => import("@/lib/chat-entry"))
      .then((mod) => mod.primeChatEntryEarly(window.location))
      .catch(ignoreChunkLoadError);
  }

  const [{ StartClient }, { hydrateRoot }] = await Promise.all([
    loadChunk(() => import("@tanstack/react-start/client")),
    loadChunk(() => import("react-dom/client")),
  ]);

  // The entry and the chunks hydration needs loaded: tell the boot watchdog.
  markBooted();
  hydrateRoot(document, <StartClient />);

  // Once the page has loaded and the browser is idle, download (not run) the
  // chunks this visitor will probably need next.
  afterLoadIdle(() => {
    void loadChunk(() => import("@/lib/prefetch"))
      .then((mod) => mod.prefetchLikelyNext())
      .catch(ignoreChunkLoadError);
  });
}

void bootstrap();
