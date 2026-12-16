import { whenIdle } from "@/lib/idle";
import {
  isChatStoreLoaded,
  subscribeChatStoreLoaded,
} from "@/stores/chat-store-loaded";
import {
  // React's own lazy, not lib/recoverable-lazy: this is in the entry chunk,
  // and a toaster that failed to load costs only toasts until the next reload.
  lazy,
  Suspense,
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from "react";

function NoToaster() {
  return null;
}

// Sonner and the toast card are about 45 KB raw that no public page shows
// before someone does something, so the root mounts the Toaster after first
// paint instead of in the entry. The chat store loading counts as "now":
// that is the signed-in app, which raises toasts as soon as it runs.
// A failed load renders nothing and goes to the deploy recovery script
// (lib/boot-watchdog); Vite resolves to nothing when that script took it.
const Toaster = lazy<ComponentType>(() =>
  import("@/components/ui/toast").then(
    (mod) => ({ default: mod?.Toaster ?? NoToaster }),
    () => {
      try {
        window.__yapRecover?.();
      } catch {
        // Recovery is best effort; the page still runs without toasts.
      }
      return { default: NoToaster };
    },
  ),
);

export function DeferredToaster() {
  const [idle, setIdle] = useState(false);
  const chatStoreLoaded = useSyncExternalStore(
    subscribeChatStoreLoaded,
    isChatStoreLoaded,
    () => false,
  );

  useEffect(() => whenIdle(() => setIdle(true)), []);

  if (!idle && !chatStoreLoaded) return null;
  return (
    <Suspense fallback={null}>
      <Toaster />
    </Suspense>
  );
}
