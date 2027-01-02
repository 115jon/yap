const TEXT_FIELD = 'input:not([type="range"]), textarea, [contenteditable]';

/**
 * Whether the media viewer around `element` may act on a key press: no
 * modifier held, not typed in a field, not aimed at a menu or dialog above the
 * viewer, and not a Space that presses the focused button.
 */
export function isViewerKey(event: KeyboardEvent, element: Element | null) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return false;
  const target = event.target as Element;
  if (target.closest(TEXT_FIELD)) return false;
  if (event.key === " " && target.closest("button")) return false;
  return (
    target === document.body ||
    Boolean(element?.closest('[role="dialog"]')?.contains(target))
  );
}
