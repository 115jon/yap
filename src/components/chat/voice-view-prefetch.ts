import { ignoreChunkLoadError } from "@/lib/load-chunk";
import { loadVoiceChannelView } from "./voice-channel-view-chunk";

let prefetched = false;

function dataSaverOn(): boolean {
  if (typeof navigator === "undefined") return false;
  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean } }
  ).connection;
  return connection?.saveData === true;
}

/**
 * Fetches the voice stage's chunks ahead of the first join, once per page
 * load: a join clicked after a long idle then finds them in the cache
 * instead of waiting on a slow chunk (and on React's Suspense reveal
 * throttle behind it). The caller picks the moment (after the verified
 * bootstrap, on an idle moment, for a server that has voice channels). A
 * visitor with data saver on keeps the fetch for the pointer-down on a voice
 * row, as before. It shares `loadVoiceChannelView` with the lazy view and the
 * join intent, so the view never loads twice.
 */
export function prefetchVoiceChannelViewOnce(): void {
  if (prefetched || dataSaverOn()) return;
  prefetched = true;
  void loadVoiceChannelView().catch(ignoreChunkLoadError);
}

export function resetVoiceViewPrefetchForTests(): void {
  prefetched = false;
}
