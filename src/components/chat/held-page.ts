/**
 * Older rows that land while a jump runs stay out of the list until it is still
 * again. A list given rows above writes its position to stay where it is, and a
 * write ends a browser's smooth scroll short of its target.
 */

import { clog } from "@/lib/console-logger";
import type { Message } from "@/lib/types";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useState,
  type RefObject,
} from "react";
import type { VirtualizerHandle } from "virtua";

const log = clog("HeldPage");

/** With nothing moving, the rows go in this long after the jump is over. */
const SETTLE_MS = 300;
/** A jump still running this long after rows were held lets them go. */
const BACKSTOP_MS = 5000;

type Align = "start" | "center" | "end";

/** What is asked of the hold: the jump that runs, if one does. */
interface Jumping {
  readonly jump: { id: string; options: { align: Align } } | null;
}

export class HeldPage {
  /** Rows above those shown are kept back. Set as a render is committed. */
  holding = false;
  /** The next render shows every row. */
  passing = false;
  /** Called as the rows are let go. */
  onRelease: () => void = () => {};
  /** The jump is over: the rows go in at the next rest. */
  private due = false;
  /** A button is down on the list. */
  private pressed = false;
  /** The rows of the last commit, message id to row index, and their list. */
  private rows: ReadonlyMap<string, number> | null = null;
  private list: VirtualizerHandle | null = null;
  private settle: ReturnType<typeof setTimeout> | undefined;
  private backstop: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly touching: RefObject<boolean>,
    private readonly jumping: Jumping,
    private readonly render: () => void,
  ) {}

  /** A jump is over, arrived or not. */
  jumpEnded() {
    if (!this.holding) return;
    this.due = true;
    clearTimeout(this.backstop);
    this.backstop = undefined;
    this.wait();
  }

  /** Another jump, toward a row that is shown. */
  jumpStarted() {
    if (!this.holding || !this.due) return;
    this.due = false;
    clearTimeout(this.settle);
    this.guard();
  }

  /** The list is moving: its next rest comes to the rows. */
  moved() {
    if (this.due) clearTimeout(this.settle);
  }

  /** The list has come to rest. */
  rest() {
    if (this.due) this.release();
  }

  /** A finger or a button has lifted: rows not yet in wait a little more. */
  lifted() {
    if (this.due) this.wait();
  }

  press(down: boolean) {
    const was = this.pressed;
    this.pressed = down;
    if (was && !down) this.lifted();
  }

  /**
   * Let the rows go. Not under a finger or a button, which is no rest: a drag
   * of the scrollbar would jump. `force` is for a jump that needs them now.
   */
  release(force = false) {
    if (!this.holding) return;
    if (!force && (this.pressed || this.touching.current)) return;
    this.stop();
    this.holding = false;
    this.passing = true;
    this.onRelease();
    this.render();
  }

  /** The rows a commit gave the list, for the next render to go by. */
  shows(rows: ReadonlyMap<string, number>, list: VirtualizerHandle | null) {
    this.rows = rows;
    this.list = list;
  }

  /**
   * How many of the oldest messages to keep from the list: those above the
   * first row it has. Only reads, as the render that asks can be thrown away.
   */
  from(messages: Message[], replaced: boolean): number {
    const jump = this.jumping.jump;
    const before = this.rows;
    if (replaced || this.passing || !before) return 0;
    if (!this.holding && !jump) return 0;
    const first = messages.findIndex((message) => before.has(message.id));
    if (first <= 0) return 0;
    if (this.holding) return first;
    if (!jump) return 0;
    const index = before.get(jump.id);
    if (index === undefined) return 0;
    return reaches(this.list, index, jump.options.align) ? first : 0;
  }

  /**
   * After each commit, with whether it kept rows back. A render that was thrown
   * away never gets here, so it leaves nothing behind.
   */
  committed(holding: boolean) {
    this.holding = holding;
    this.passing = false;
    if (!holding) this.stop();
    else if (this.jumping.jump) this.guard();
    // The commit that held the rows also ended the jump (its target went), and
    // that end was told before anything was held.
    else if (!this.due) this.jumpEnded();
  }

  stop() {
    this.due = false;
    clearTimeout(this.settle);
    clearTimeout(this.backstop);
    this.backstop = undefined;
  }

  private wait() {
    clearTimeout(this.settle);
    this.settle = setTimeout(() => this.release(), SETTLE_MS);
  }

  /** No jump is known to run this long: the rows are not to stay out for ever. */
  private guard() {
    if (this.due || this.backstop !== undefined) return;
    this.backstop = setTimeout(() => {
      this.backstop = undefined;
      if (import.meta.env.DEV) {
        log.warn("Held rows let go under a jump still running");
      }
      this.release(true);
    }, BACKSTOP_MS);
  }
}

/**
 * Whether the row can take its place in the view with nothing above the first
 * row shown. Offsets of rows not yet measured are estimates: either answer is
 * safe, the first only leaves the jump as it is without this.
 */
function reaches(list: VirtualizerHandle | null, index: number, align: Align) {
  if (align === "start") return true;
  if (!list?.getItemOffset || !list.getItemSize) return false;
  const part = align === "center" ? 0.5 : 1;
  return (
    list.getItemOffset(index) + list.getItemSize(index) * part >=
    list.viewportSize * part
  );
}

interface Options {
  messages: Message[];
  /** The list is being replaced: nothing of it is held. */
  replaced: boolean;
  hold: Jumping;
  touchingRef: RefObject<boolean>;
  scrollerRef: RefObject<HTMLElement | null>;
  /** The scroller is there, and which one. */
  hasRows: boolean;
  mountKey: number;
}

/** The messages the list is to show, and the rows held back from it. */
export function useHeldPage({
  messages,
  replaced,
  hold,
  touchingRef,
  scrollerRef,
  hasRows,
  mountKey,
}: Options) {
  const [, render] = useReducer((n: number) => n + 1, 0);
  const [page] = useState(() => new HeldPage(touchingRef, hold, render));

  // Held from the first row already shown: virtua is given the rows it had.
  const from = page.from(messages, replaced);
  const holding = from > 0;
  const shown = useMemo(
    () => (from ? messages.slice(from) : messages),
    [messages, from],
  );

  useLayoutEffect(() => page.committed(holding));
  useEffect(() => () => page.stop(), [page]);

  // A button down on the list or its scrollbar. A browser may not say that a
  // drag of the scrollbar is over, so a move with no button says it too.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!hasRows || !scroller) return;
    const down = (event: PointerEvent) => {
      if (!(event.button > 0)) page.press(true);
    };
    const up = () => page.press(false);
    const move = (event: PointerEvent) => {
      if (event.buttons === 0) page.press(false);
    };
    scroller.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("pointermove", move, true);
    // Not captured: only the window's own, not each element that loses focus.
    window.addEventListener("blur", up);
    return () => {
      scroller.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("blur", up);
      page.press(false);
    };
  }, [page, scrollerRef, hasRows, mountKey]);

  return { page, shown, holding };
}
