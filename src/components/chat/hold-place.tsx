import { Component, type RefObject } from "react";
import type { VirtualizerHandle } from "virtua";
import { tellVirtua } from "./tell-virtua";

/** Where the reader is: at the end, or a row and how far below the top it is. */
type Place = "bottom" | { id: string; y: number };

interface Props {
  /** Message id to row index. */
  rows: ReadonlyMap<string, number>;
  /** Which list the rows belong to; places do not carry from one to another. */
  list: string;
  scrollerRef: RefObject<HTMLElement | null>;
  virtualizerRef: RefObject<VirtualizerHandle | null>;
  /** True while the reader is at the end. */
  atBottomRef: RefObject<boolean>;
  /** False while the list is still finding its first position. */
  readyRef: RefObject<boolean>;
  /** Set when this commit's position is held here. */
  heldRef: RefObject<boolean>;
}

function findRow(scroller: HTMLElement, id: string) {
  return Array.from(
    scroller.querySelectorAll<HTMLElement>("[data-row-id]"),
  ).find((row) => row.dataset.rowId === id);
}

/**
 * The box the reader sees: the message inside its row, so a day divider or the
 * gap a new header adds above it does not count.
 */
function boxOf(row: HTMLElement) {
  const message = row.querySelector(`[id="message-${row.dataset.rowId}"]`);
  return (message ?? row).getBoundingClientRect();
}

function readPlace(
  scroller: HTMLElement,
  remaining: ReadonlyMap<string, number>,
): Place | null {
  const top = scroller.getBoundingClientRect().top;
  const rows = Array.from(
    scroller.querySelectorAll<HTMLElement>("[data-row-id]"),
    (row) => {
      const box = boxOf(row);
      return {
        id: row.dataset.rowId as string,
        y: box.top - top,
        end: box.bottom - top,
      };
    },
  ).sort((a, b) => a.y - b.y);
  const fromTop = rows.filter((row) => row.end > 0);
  const first = fromTop[0];
  if (!first) return null;
  const staying = fromTop.filter((row) => remaining.has(row.id));

  if (remaining.has(first.id)) {
    // Prefer a row that starts in view: one cut off above may change height.
    const whole = staying.find(
      (row) => row.y >= 0 && row.y < scroller.clientHeight,
    );
    const row = whole ?? first;
    return { id: row.id, y: row.y };
  }
  // The top row went: the next one takes its place.
  if (staying[0]) return { id: staying[0].id, y: Math.max(first.y, 0) };
  // Everything from here down went: hold the last row above.
  const above = rows.filter((row) => remaining.has(row.id)).at(-1);
  return above ? { id: above.id, y: above.y } : null;
}

/**
 * Holds the reader when rows are removed. virtua keeps row sizes by index, so
 * a removal moves what is on screen; this puts a row back where it really was.
 * A class for `getSnapshotBeforeUpdate`, the one look at the old DOM.
 * Render it after the virtualizer, so virtua has done its part first.
 */
export class HoldPlace extends Component<Props> {
  private observer: ResizeObserver | undefined;

  getSnapshotBeforeUpdate(previous: Props): Place | null {
    const { rows, list, scrollerRef, atBottomRef, readyRef, heldRef } =
      this.props;
    heldRef.current = false;
    const scroller = scrollerRef.current;
    if (
      !scroller ||
      !readyRef.current ||
      previous.list !== list ||
      previous.rows === rows ||
      [...previous.rows.keys()].every((id) => rows.has(id))
    ) {
      return null;
    }
    return atBottomRef.current ? "bottom" : readPlace(scroller, rows);
  }

  componentDidUpdate(_: Props, __: unknown, place: Place | null) {
    if (!place) return;
    const scroller = this.props.scrollerRef.current;
    if (!scroller) return;
    this.props.heldRef.current = true;
    this.observer?.disconnect();
    this.observer = undefined;
    this.restore(scroller, place);

    // virtua measures the moved rows before the paint and they shift again.
    // An observer made now is called after virtua's.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      this.restore(scroller, place);
    });
    observer.observe(scroller);
    this.observer = observer;
  }

  componentWillUnmount() {
    this.observer?.disconnect();
  }

  private restore(scroller: HTMLElement, place: Place) {
    if (place === "bottom") {
      // virtua's own scroll to the end follows rows that are measured later.
      this.props.virtualizerRef.current?.scrollToIndex(
        this.props.rows.size - 1,
        { align: "end" },
      );
      tellVirtua(scroller);
      return;
    }
    const row = findRow(scroller, place.id);
    if (!row) {
      const index = this.props.rows.get(place.id);
      if (index === undefined) return;
      this.props.virtualizerRef.current?.scrollToIndex(index, {
        align: "start",
        offset: -place.y,
      });
      tellVirtua(scroller);
      return;
    }
    const moved =
      boxOf(row).top - scroller.getBoundingClientRect().top - place.y;
    if (Math.abs(moved) < 1) return;
    const before = scroller.scrollTop;
    scroller.scrollTop += moved;
    if (scroller.scrollTop !== before) tellVirtua(scroller);
  }

  render() {
    return null;
  }
}
