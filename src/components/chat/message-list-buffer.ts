/**
 * Pixels the message list renders beyond the viewport. Rows inside it are
 * mounted already, so anything that loads lazily per row (link embeds) starts
 * within the same distance and is ready before the row scrolls into view.
 */
export const VIRTUALIZER_BUFFER_PX = 800;

/** Marks the list's scroll container, so a row's observer can use it as root. */
export const MESSAGE_SCROLLER_ATTRIBUTE = "data-message-scroller";
