import { Component, type RefObject } from "react";
import type { VirtualizerHandle } from "virtua";
import {
  boxOf,
  findRow,
  type Jump,
  type ListHold,
  type Place,
} from "./list-hold";

interface Props<Options> {
  refresh?: Place;
  /** Message id to row index. */
  rows: ReadonlyMap<string, number>;
  /** Which list the rows belong to; places do not carry from one to another. */
  list: string;
  scrollerRef: RefObject<HTMLElement | null>;
  virtualizerRef: RefObject<VirtualizerHandle | null>;
  /** How far down the scroller the first row starts. */
  startMargin: number;
  hold: ListHold<Options>;
  /** False while the list is still finding its first position. */
  readyRef: RefObject<boolean>;
  /** Set when this commit's position is held here. */
  heldRef: RefObject<boolean>;
  /** Start a jump over again, toward its target's new row. */
  onReaim: (jump: Jump<Options>) => void;
}

type Before = "bottom" | Place | null;

/**
 * The row the reader is looking at, of those that stay: the first that starts in
 * view, or the one that takes the top row's place when that row goes.
 */
function visibleRows(scroller: HTMLElement) {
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
  return rows;
}
function readPlace(
  scroller: HTMLElement,
  remaining: ReadonlyMap<string, number>,
): Place | null {
  const rows = visibleRows(scroller);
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
 * a removal moves what is on screen; `ListHold` puts it back, and keeps it
 * there while virtua measures.
 * A class for `getSnapshotBeforeUpdate`, the one look at the old DOM.
 * Render it after the virtualizer, so virtua has done its part first.
 */
export class HoldPlace<Options> extends Component<Props<Options>> {
  static firstVisible(scroller: HTMLElement): Place | undefined {
    const first = visibleRows(scroller).find(
      (row) => row.end > 0 && row.y < scroller.clientHeight,
    );
    if (first) return { id: first.id, y: first.y };
  }
  componentDidMount() {
    this.props.hold.seekRow = (id) => this.seek({ id, y: 0 });
  }

  getSnapshotBeforeUpdate(previous: Props<Options>): Before {
    const { rows, list, scrollerRef, hold, readyRef, heldRef } = this.props;
    heldRef.current = false;
    const scroller = scrollerRef.current;
    const { refresh } = this.props;
    if (
      scroller &&
      refresh &&
      previous.refresh !== refresh &&
      previous.list === list &&
      rows.has(refresh.id)
    ) {
      return refresh;
    }
    if (
      !scroller ||
      previous.list !== list ||
      previous.rows === rows ||
      [...previous.rows.keys()].every((id) => rows.has(id))
    ) {
      return null;
    }
    // A move the reader made since the last scroll event counts first.
    hold.look();
    // The held row went: a scroll toward it has nothing to bring back.
    if (hold.place && !rows.has(hold.place.id)) hold.release();
    if (!hold.jump) {
      if (!readyRef.current) return null;
      // Under a reader who is moving, only what they see is kept: a jump to
      // the end would undo their scroll before it has started.
      if (hold.atEnd.current && !hold.moving) return "bottom";
      // A row already held is the reader's place, wherever it is just now:
      // what is on screen may still be waiting for rows to be measured.
      const held = hold.place;
      if (held && rows.has(held.id) && findRow(scroller, held.id)) return held;
    }
    return readPlace(scroller, rows);
  }

  componentDidUpdate(_: Props<Options>, __: unknown, before: Before) {
    if (!before) return;
    const { rows, hold, heldRef, onReaim } = this.props;
    heldRef.current = true;
    const jump = hold.jump;
    if (jump) hold.halt();

    // The target itself went. A reader who was at the end when the jump began
    // goes back there, if that end is loaded. One the halt found moving stays.
    if (
      jump?.fromEnd &&
      hold.follow &&
      hold.jump === jump &&
      !rows.has(jump.id)
    ) {
      hold.stopJump();
      hold.atEnd.current = true;
      hold.toEnd();
      return;
    }

    if (before === "bottom") {
      hold.toEnd();
    } else {
      hold.keep(before, () => this.seek(before));
    }

    // One the halt found over already is not started again.
    if (!jump || hold.jump !== jump) return;
    if (rows.has(jump.id)) onReaim(jump);
    // The target went and the reader does not go back: they stay where they are.
    else hold.stopJump();
  }

  /** Ask the virtualizer to render a held row that dropped out. */
  private seek({ id, y }: Place) {
    const index = this.props.rows.get(id);
    if (index === undefined) return;
    this.props.virtualizerRef.current?.scrollToIndex(index, {
      align: "start",
      offset: -y,
    });
    // Where virtua points that scroll, worked out as it does at each write: by
    // row number, even once that is another row's.
    return () => {
      const { virtualizerRef, startMargin, rows } = this.props;
      const row = virtualizerRef.current?.getItemOffset(index) ?? Number.NaN;
      return { top: -y + startMargin + row, moved: rows.get(id) !== index };
    };
  }

  render() {
    return null;
  }
}
