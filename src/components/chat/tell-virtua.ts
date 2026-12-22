/**
 * virtua hears of a scripted scroll only with the scroll event, a frame later.
 * This tells it before the next paint. It waits for the running commit to end,
 * because virtua may flush a render from its scroll handler.
 */
export function tellVirtua(scroller: HTMLElement) {
  queueMicrotask(() => scroller.dispatchEvent(new Event("scroll")));
}
