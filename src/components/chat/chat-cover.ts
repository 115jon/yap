import { useLayoutEffect } from "react";

let covers = 0;
const returns = new Set<() => void>();

export function isChatCovered() {
  return covers > 0;
}

export function onChatUncovered(check: () => void) {
  returns.add(check);
  return () => {
    returns.delete(check);
  };
}

/** A full surface can hide a mounted chat without blurring the window. */
export function useCoversChat(active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    covers++;
    return () => {
      if (--covers !== 0) return;
      // A replacement may mount in the same commit. Wait for its layout effect.
      queueMicrotask(() => {
        if (!isChatCovered()) {
          for (const check of returns) check();
        }
      });
    };
  }, [active]);
}
