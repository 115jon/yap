import { useEffect, useSyncExternalStore } from "react";

import {
  isEmojiDataReady,
  scheduleEmojiDataLoad,
  subscribeEmojiData,
} from "@/lib/emoji";

/**
 * True once the native emoji set is indexed.
 *
 * The set loads in its own chunk, after the first render, so anything that
 * resolves emoji during render (inline text, tokens, labels) calls this to
 * re-render once the index lands. The first component to mount with it also
 * starts that load (at idle). The return value doubles as a memo dependency
 * for derived emoji data.
 */
export function useEmojiDataReady(): boolean {
  const ready = useSyncExternalStore(
    subscribeEmojiData,
    isEmojiDataReady,
    isEmojiDataReady,
  );
  useEffect(() => {
    if (!ready) scheduleEmojiDataLoad();
  }, [ready]);
  return ready;
}
