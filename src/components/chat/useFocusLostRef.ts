import { useCallback } from "react";

/**
 * A ref for a box that can leave the page while it holds the focus.
 * `onFocusLost` is called when the focus has then fallen to the page.
 */
export function useFocusLostRef(onFocusLost: (() => void) | undefined) {
  // A ref's cleanup runs while the element is still in the page, so it can tell
  // whether the focus goes with it.
  return useCallback(
    (element: HTMLDivElement) => () => {
      if (!element.contains(document.activeElement)) return;
      queueMicrotask(() => {
        const focused = document.activeElement;
        if (!focused || focused === document.body) onFocusLost?.();
      });
    },
    [onFocusLost],
  );
}
