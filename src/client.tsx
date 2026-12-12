// First: React Scan has to install its devtools hook before react-dom runs.
import { startReactScan } from "virtual:dev-react-scan";
import { hydrateRoot } from "react-dom/client";

import { afterLoadIdle } from "@/lib/idle";

async function bootstrap() {
  startReactScan();

  const { StartClient } = await import("@tanstack/react-start/client");

  hydrateRoot(document, <StartClient />);

  // Once the page has loaded and the browser is idle, download (not run) the
  // chunks this visitor will probably need next.
  afterLoadIdle(() => {
    void import("@/lib/prefetch").then((mod) => mod.prefetchLikelyNext());
  });
}

void bootstrap();
