import type { RefObject } from "react";
import { tellVirtua } from "./tell-virtua";

/** This close to the end counts as at the end. */
export const BOTTOM_LOCK_THRESHOLD_PX = 12;
/** A glide, or a turn of the wheel, is over after this long without a move. */
const QUIET_MS = 150;
/** As long as a glide's frame is waited for. */
const NO_FRAME_MS = 1000;
/** A glide that has not moved for this many frames, and this long, is over. */
const STILL_FRAMES = 5;
const STILL_MS = 80;
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

const TYPING = "input, textarea, select, [contenteditable]";

/** A row and how far below the top of the list the reader sees it. */
export type Place = { id: string; y: number };

/**
 * Where a scroll to a row points now. `moved`: its row number has gone to
 * another row.
 */
export type Aim = { top: number; moved: boolean };

/** Scrolls toward a held row, and says where that scroll points. */
export type Seek = () => (() => Aim) | undefined;

/** A move to one message, until it arrives or the reader takes over. */
export interface Jump<Options> {
  id: string;
  options: Options;
  smooth: boolean;
  /** The last scroll toward it has been asked for. */
  aimed: boolean;
  /** A smooth scroll toward it has started. */
  glided: boolean;
  /** Its scroll has been asked for once more. */
  again: boolean;
  /** The reader was at the end when it, or the jump it replaced, began. */
  fromEnd: boolean;
  /** To a saved place, fetched: see `keepRow`. */
  saved: boolean;
}

/** A key the browser would scroll this list with. */
function scrollsList(scroller: HTMLElement, { key, target }: KeyboardEvent) {
  if (!SCROLL_KEYS.has(key)) return false;
  // Nothing focused, or focus inside the list: a menu, a dialog or the sidebar
  // keeps its keys. A key sent to `window` itself has no element.
  const focused = target as Element;
  if (!(focused instanceof Element)) return false;
  if (focused !== document.body && !scroller.contains(focused)) return false;
  // Typing keeps them too, and Space presses a button or a link.
  return !focused.closest(
    key === " " ? `${TYPING}, button, a, [role="button"]` : TYPING,
  );
}

export function findRow(scroller: HTMLElement, id: string) {
  return Array.from(
    scroller.querySelectorAll<HTMLElement>("[data-row-id]"),
  ).find((row) => row.dataset.rowId === id);
}

/**
 * The box the reader sees: the message inside its row, so a day divider or the
 * gap a new header adds above it does not count.
 */
export function boxOf(row: HTMLElement) {
  const message = row.querySelector(`[id="message-${row.dataset.rowId}"]`);
  return (message ?? row).getBoundingClientRect();
}

/**
 * Where the list is held: at the end, or on a row after a removal. One rule
 * ends either: only the reader does. A position no script set is theirs; every
 * scripted move goes through here (`moveTo`, and virtua's `scrollTo` and
 * `scrollBy`, watched while attached).
 */
export class ListHold<Options = unknown> {
  place: Place | null = null;
  jump: Jump<Options> | null = null;
  /** False while newer messages are not loaded: their end is not the end. */
  follow = true;
  /** Called when a jump ends before it has arrived. */
  onJumpStopped: (jump: Jump<Options>) => void = () => {};
  /** Called at every end of a jump, arrived or not; not for `reset`. */
  onJumpEnded: () => void = () => {};
  /** Asks the virtualizer once more for a smooth scroll that never started. */
  onAskAgain: (jump: Jump<Options>) => void = () => {};
  /** The position virtua works from, which it adds a correction to. */
  offset: () => number | undefined = () => undefined;

  private scroller: HTMLElement | null = null;
  /** The place held since a jump to a saved one settled. */
  private saved: Place | null = null;
  /** Where a script, or the last look, left the list. */
  private known = 0;
  private glide: { up: boolean } | null = null;
  /** A wheel, key or scrollbar is in use. */
  private busy = false;
  private skipped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private frame = 0;
  /** Asks the virtualizer for the held row; once for each hold. */
  private seek: Seek | null = null;
  /** That scroll has not been made yet. */
  private sought = false;
  /**
   * virtua writes such a scroll's target again each time rows are measured,
   * and has no way to call that off. `aim` is where it points now, for as long
   * as virtua may still be writing.
   */
  private aim: (() => Aim) | null = null;
  private aimTimer: ReturnType<typeof setTimeout> | undefined;
  /** The reader has left that target, or it is not theirs any more. */
  private overruled = false;
  /** Input since that scroll began, which may not have moved anything yet. */
  private touched = false;
  /** virtua still has the smooth write of a stopped jump to make. */
  private calledOff = false;

  constructor(
    /** True while the reader is at the end. */
    readonly atEnd: RefObject<boolean>,
    private readonly touching: RefObject<boolean>,
  ) {}

  /** True while a saved place's row is kept. */
  get keepingSaved() {
    return this.place !== null && this.place === this.saved;
  }

  /** A wheel, key, finger or the scrollbar is moving the list. */
  get moving() {
    return this.busy || this.touching.current === true;
  }

  /** Watch the list. `content` is the element whose height is the rows'. */
  attach(scroller: HTMLElement, content: Element | null) {
    this.scroller = scroller;
    this.known = scroller.scrollTop;
    const undo: (() => void)[] = [];

    for (const name of ["scrollTo", "scrollBy"] as const) {
      const own = Object.getOwnPropertyDescriptor(scroller, name);
      const real = scroller[name] as
        | ((this: Element, ...args: unknown[]) => void)
        | undefined;
      const watched = (...args: unknown[]) => {
        // A move of the reader's not yet heard of counts before this one.
        this.look();
        if (name === "scrollTo") {
          const to = args[0] as ScrollToOptions | undefined;
          // The smooth write of a jump that was stopped before it started.
          if (this.calledOff && to?.behavior === "smooth") return;
          if (this.stale(to)) return;
          const by = this.meant(to);
          if (by !== undefined)
            return scroller.scrollBy({ top: by, behavior: "instant" });
        }
        const from = scroller.scrollTop;
        real?.apply(scroller, args);
        this.scripted(from, args[0], name === "scrollBy");
      };
      Object.defineProperty(scroller, name, {
        configurable: true,
        writable: true,
        value: watched,
      });
      undo.push(() => {
        if (own) Object.defineProperty(scroller, name, own);
        else delete (scroller as unknown as Record<string, unknown>)[name];
      });
    }

    // virtua writes what it measures into the styles of its container and of
    // each row's box, however late, and the callback runs before the paint.
    // So a held position is corrected for as long as rows are still moving,
    // with nothing that polls.
    if (content && typeof MutationObserver !== "undefined") {
      const rows = new MutationObserver((records) => {
        const measured = records.some(
          ({ target }) => target === content || target.parentNode === content,
        );
        if (!measured) return;
        if (this.aim || this.calledOff) this.expire();
        // virtua is still at work on a smooth scroll it has not started.
        if (this.jump?.aimed && this.unstarted) this.wait();
        this.hold();
      });
      rows.observe(content, { attributeFilter: ["style"], subtree: true });
      undo.push(() => rows.disconnect());
    }
    // A shorter list (window, keyboard, a growing composer) moves no row and
    // fires no scroll event.
    if (typeof ResizeObserver !== "undefined") {
      const box = new ResizeObserver(() => {
        if (this.aim || this.calledOff) this.expire();
        this.hold();
      });
      box.observe(scroller);
      undo.push(() => box.disconnect());
    }

    const listen = <K extends keyof HTMLElementEventMap>(
      target: EventTarget,
      type: K,
      listener: (event: HTMLElementEventMap[K]) => void,
    ) => {
      const options = { capture: true, passive: true };
      target.addEventListener(type, listener as EventListener, options);
      undo.push(() =>
        target.removeEventListener(type, listener as EventListener, options),
      );
    };
    listen(scroller, "wheel", (event) => {
      // Read before any delta: Firefox says that a mouse wheel counts in lines
      // only to a listener that asks for the mode first.
      const steps = event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL;
      // Sideways and zoom do not scroll the list.
      if (event.deltaY === 0 || event.ctrlKey) return;
      // Under a wheel counted in lines the browser ends a glide itself, and a
      // position written then drops the turn. One in pages is taken for the same.
      this.input(!steps);
    });
    listen(scroller, "touchstart", () => this.input());
    // A press on the list itself may be on its scrollbar, which lies beside the
    // content or, as an overlay, over it. Under a glide only one beside it is
    // taken for that: the rows take no presses while the list scrolls, so one
    // inside is a row's. It is the reader's too: what it opens is not to be
    // pushed out of view.
    listen(scroller, "pointerdown", (event) => {
      const bar =
        event.target === scroller &&
        (!this.glide ||
          event.offsetX < 0 ||
          event.offsetX >= scroller.clientWidth);
      if (bar) this.input();
      else this.place = null;
    });
    listen(window, "keydown", (event) => {
      if (scrollsList(scroller, event)) this.input();
    });

    return () => {
      this.stopWaiting();
      this.forget();
      for (const step of undo) step();
      this.scroller = null;
      this.glide = null;
      this.busy = false;
    };
  }

  /** Another list: nothing is carried over. */
  reset() {
    this.stopWaiting();
    this.calledOff = false;
    // A new list is not one whose last page has just arrived.
    this.follow = true;
    this.release();
    this.seek = null;
    this.sought = false;
    this.jump = null;
    this.glide = null;
    this.busy = false;
    this.skipped = false;
  }

  /**
   * Whether the newer messages are all loaded. With the last page the end moves
   * away from a reader at the end of what was loaded, who does not go with it.
   */
  setFollow(follow: boolean) {
    if (follow && !this.follow) {
      const there = this.atTheEnd();
      this.atEnd.current &&= there;
      // Nothing came with it: the kept row is at the end of everything after
      // all, and the reader there follows what is sent next.
      if (there && this.keepingSaved) {
        this.atEnd.current = true;
        this.place = null;
      }
    }
    this.follow = follow;
  }

  /**
   * True when the reader moved the list since the last look. That is what ends
   * "at the end", a held row and a running jump.
   */
  look() {
    const scroller = this.scroller;
    if (!scroller) return false;
    const top = scroller.scrollTop;
    const moved = top - this.known;
    if (Math.abs(moved) < 1) return false;
    this.known = top;
    // A smooth scroll is ours for as long as it keeps its direction.
    if (this.glide && (this.glide.up ? moved < 0 : moved > 0)) return false;
    const left = scroller.scrollHeight - top - scroller.clientHeight;
    // Content that shrank pulls a position at the end up with it, and leaves
    // the reader at the end.
    if (moved < 0 && left < 1) {
      if (!this.place && !this.jump) this.atEnd.current = true;
      return false;
    }

    this.glide = null;
    this.release();
    // Only the reader's own moves say they are still moving.
    if (this.busy) this.wait();
    this.stopJump();
    if (left <= BOTTOM_LOCK_THRESHOLD_PX) this.atEnd.current = true;
    else if (moved < 0) this.atEnd.current = false;
    return true;
  }

  /** Put the list back where it is held, unless someone is moving it. */
  hold() {
    const scroller = this.scroller;
    // Nothing held, so no need to read the layout while the list scrolls.
    if (!scroller || (!this.atEnd.current && !this.place)) return;
    this.look();
    // Also while the reader is busy: the flag is not to outlast the end it was
    // set at.
    if (!this.follow) this.atEnd.current &&= this.atTheEnd();
    if (this.touching.current || this.busy || this.glide || this.jump) {
      this.skipped = true;
      return;
    }
    this.skipped = false;
    if (this.atEnd.current) {
      this.place = null;
      if (this.follow) this.toEnd();
    } else {
      this.putBack();
    }
  }

  /** Hold the reader on a row. `seek` brings it back if it is not rendered. */
  keep(place: Place, seek: Seek) {
    this.place = place;
    this.seek = seek;
    this.putBack();
  }

  /** From the list's scroll handler. */
  scrolled() {
    const theirs = this.look();
    if (this.glide || this.jump?.aimed) this.wait();
    if (!theirs) this.hold();
  }

  /** A finger has lifted: its fling, if any, shows in the next moves. */
  released() {
    this.wait();
  }

  /** The list has come to rest. */
  rested() {
    if (this.skipped) this.hold();
  }

  toEnd() {
    const scroller = this.scroller;
    if (!scroller) return;
    const { scrollHeight, scrollTop, clientHeight } = scroller;
    // A write to a list already there would cut short a bounce past the end.
    // Where it stands is still ours: a removal may have just pulled it there.
    if (scrollHeight - scrollTop - clientHeight >= 1) this.moveTo(scrollHeight);
    else this.known = scrollTop;
  }

  moveTo(top: number) {
    const scroller = this.scroller;
    if (!scroller) return;
    const before = scroller.scrollTop;
    scroller.scrollTop = top;
    this.known = scroller.scrollTop;
    if (this.known !== before) tellVirtua(scroller);
  }

  /** False when the row is not rendered. */
  restore(place: Place) {
    const scroller = this.scroller;
    const row = scroller && findRow(scroller, place.id);
    if (!scroller || !row) return false;
    const moved =
      boxOf(row).top - scroller.getBoundingClientRect().top - place.y;
    // A write of `scrollTop` lands on a whole pixel, so the fractions of
    // virtua's corrections add up: past half a pixel, one write takes them
    // back. Only where the list stands as our last write or look left it: a
    // smaller move that someone else made stays theirs, as `look` leaves it.
    const ours = scroller.scrollTop === this.known;
    if (ours ? Math.abs(moved) > 0.5 : Math.abs(moved) >= 1)
      this.moveTo(scroller.scrollTop + moved);
    return true;
  }

  private putBack() {
    if (!this.place || this.restore(this.place)) return;
    const seek = this.seek;
    this.seek = null;
    if (!seek) return;
    this.sought = true;
    this.overruled = false;
    // Input from before the row was chosen does not count against its scroll.
    this.touched = false;
    // The last target is not to judge the writes of this scroll.
    this.forget();
    this.aim = seek() ?? null;
    this.expire();
  }

  startJump(id: string, options: Options, smooth: boolean, saved = false) {
    this.stopWaiting();
    // By position too: a list opening at a message still has the flag set.
    const fromEnd =
      this.jump?.fromEnd ?? (this.atEnd.current && this.atTheEnd());
    this.atEnd.current = false;
    this.place = null;
    this.seek = null;
    this.sought = false;
    this.forget();
    // The same jump aimed again: what the list still moves is its own glide,
    // until the new scroll or until the list is quiet.
    const same = this.jump?.options === options ? this.jump : null;
    // The list may still be gliding for the jump before, too.
    if (same || this.glide) this.wait();
    this.busy = false;
    // One more ask for a jump, however often it is started over.
    const again = same?.again ?? false;
    this.jump = {
      id,
      options,
      smooth,
      aimed: false,
      glided: false,
      again,
      fromEnd,
      saved,
    };
  }

  /** The last scroll of the jump has been asked for. */
  aimed() {
    if (!this.jump) return;
    this.jump.aimed = true;
    this.wait();
  }

  /** End a jump that has not arrived: the reader acted, or the target went. */
  stopJump() {
    const jump = this.jump;
    if (!jump) return;
    this.jump = null;
    this.glide = null;
    this.atEnd.current = this.atTheEnd();
    this.onJumpStopped(jump);
    this.onJumpEnded();
  }

  /** Halt a smooth scroll where it is, to start another or none. */
  halt() {
    // With the glide still known, what it has moved is ours, not the reader's.
    // It stays known, in case it goes on after all.
    this.look();
    const scroller = this.scroller;
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight) return;
    const top = scroller.scrollTop;
    // Firefox can glide on after a write of where the list already is, so the
    // list is moved 1 px and back: up, or down where it is at the top.
    for (const to of [top < 1 ? top + 1 : top - 1, top])
      scroller.scrollTo?.({ top: to, behavior: "instant" });
  }

  /** Nothing is held any more, and no scroll to what was held is to land. */
  release() {
    this.place = null;
    this.overruled = true;
  }

  /** Another scroll is about to be asked of virtua, which ends the last one. */
  forget() {
    clearTimeout(this.aimTimer);
    this.aim = null;
    this.calledOff = false;
  }

  /**
   * virtua may still be measuring its way to the target of a stopped jump. A
   * smooth scroll it writes once, so that write is refused. An instant one it
   * writes again as rows are measured: the caller asks it for `top`, where the
   * list stands, and that write is not to move the reader later.
   */
  callOff(smooth: boolean, top: number) {
    // Smooth: a held row may have been sought since the jump began, and the
    // writes of that scroll are still to be judged.
    if (smooth) this.calledOff = true;
    else this.aim = () => ({ top, moved: true });
    this.expire();
  }

  /**
   * virtua ends a scroll 150 ms after the last row it measured. The target is
   * kept twice that, counted from the same measurements.
   */
  private expire() {
    clearTimeout(this.aimTimer);
    this.aimTimer = setTimeout(() => {
      const { calledOff, scroller } = this;
      this.forget();
      // virtua went into the mode of that scroll before the write was refused,
      // and only the end of a scroll takes it out: a tap makes none.
      if (calledOff && scroller) tellVirtua(scroller);
    }, 2 * QUIET_MS);
  }

  /**
   * virtua's write toward a row that is not to be brought back: the reader has
   * left it or is using the list, or its number is another row's by now. It is
   * the very number virtua works out, so anything else, however close, passes.
   * virtua's corrections of measured rows are `scrollBy`, which is not looked
   * at, or, at the ends, `scrollTo` from where the reader is: that is the
   * target only for a reader who has not left it.
   */
  private stale(options: unknown) {
    const top = (options as ScrollToOptions | undefined)?.top;
    if (!this.aim || top === undefined) return false;
    const aim = this.aim();
    if (!aim.moved && !this.overruled && !this.touched) return false;
    return Math.abs(top - aim.top) < 0.5;
  }

  /**
   * The distance virtua meant by a position it writes while the reader is
   * acting. At either end of the list it writes a correction so, which undoes
   * a turn of theirs that it has not heard of. Left as written: a position
   * during a jump, a held row's target, and where the list is already, or a
   * nudge of it.
   */
  private meant(to: ScrollToOptions | undefined) {
    const scroller = this.scroller;
    if (!scroller || !this.moving || this.jump) return;
    if (to?.behavior !== "instant" || to.top === undefined) return;
    if (this.aim && Math.abs(to.top - this.aim().top) < 0.5) return;
    // The 1 px of a nudge comes back as more on a scaled display.
    if (Math.abs(to.top - scroller.scrollTop) < 2) return;
    const from = this.offset();
    if (from === undefined) return;
    // A list that has shrunk past that position was pulled up by the browser
    // already: the distance would move the reader twice.
    if (from > scroller.scrollHeight - scroller.clientHeight + 1) return;
    return to.top - from;
  }

  /** A wheel, key, finger or the scrollbar: theirs, even before it moves. */
  private input(halts = true) {
    // A glide can run on under input. Halted first, while it is still known, so
    // that what it moved is not taken for the reader's.
    if (this.glide) {
      if (halts) this.halt();
      // A glide to the newest message is no jump's: it counts the reader as at
      // the end before it is there, and no jump's end takes that back.
      if (!this.jump) this.atEnd.current = this.atTheEnd();
    }
    this.place = null;
    this.seek = null;
    this.sought = false;
    this.stopJump();
    this.glide = null;
    this.busy = true;
    this.touched = true;
    this.wait();
  }

  private atTheEnd() {
    const scroller = this.scroller;
    if (!scroller) return this.atEnd.current;
    const left =
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    return left <= BOTTOM_LOCK_THRESHOLD_PX;
  }

  /** A smooth jump that virtua has not started to scroll. */
  private get unstarted() {
    return this.jump?.smooth === true && !this.jump.glided;
  }

  private wait() {
    this.stopWaiting();
    // virtua drops a smooth scroll after 150 ms with nothing measured. Twice
    // that with no scroll started, and none is coming.
    const quiet = this.unstarted ? 2 * QUIET_MS : QUIET_MS;
    this.timer = setTimeout(() => {
      this.busy = false;
      this.touched = false;
      if (this.jump?.aimed && this.jump.glided) this.watchGlide();
      else if (!this.askAgain()) this.settle();
    }, quiet);
  }

  /**
   * virtua drops a smooth scroll, and does not say, when the rows it needs are
   * not measured within 150 ms. They are measured later all the same, so a jump
   * that has not started is asked for once more. False where it is not.
   */
  private askAgain() {
    const jump = this.jump;
    if (!jump?.aimed || !this.unstarted || jump.again) return false;
    // A move of the reader's not heard of yet ends the jump instead.
    if (this.look()) return false;
    jump.again = true;
    this.onAskAgain(jump);
    this.wait();
    return true;
  }

  private stopWaiting() {
    clearTimeout(this.timer);
    cancelAnimationFrame(this.frame);
  }

  /**
   * A jump's glide looks over. A busy page runs the wait before the glide has
   * drawn, though, and a glide starts too gently to be seen at once: it is over
   * only after several frames in a row that have not moved it.
   */
  private watchGlide() {
    if (this.movedOn()) return this.wait();
    let calls = 0;
    let since = 0;
    const look = (now: number) => {
      if (this.movedOn()) return this.wait();
      if (calls++ === 0) since = now;
      // The first call runs before its frame is drawn.
      if (calls <= STILL_FRAMES || now - since < STILL_MS) {
        this.frame = requestAnimationFrame(look);
        return;
      }
      this.stopWaiting();
      this.settle();
    };
    this.frame = requestAnimationFrame(look);
    // A hidden page draws none.
    this.timer = setTimeout(() => {
      this.stopWaiting();
      this.settle();
    }, NO_FRAME_MS);
  }

  /** True when the list has moved since the last look. */
  private movedOn() {
    const seen = this.known;
    this.look();
    return this.known !== seen;
  }

  /** Nothing is moving the list any more. */
  private settle() {
    this.glide = null;
    const jump = this.jump;
    if (jump?.aimed) {
      this.jump = null;
      // A jump that lands at the end leaves the reader at the end.
      this.atEnd.current = this.atTheEnd();
      // At the end of only what is loaded nothing else holds the place, and
      // what loads late above it would push it out of the reader's view.
      if (jump.saved && !this.follow) this.keepRow(jump.id);
      this.onJumpEnded();
    }
    this.rested();
  }

  /**
   * Hold a row where it stands now, until the reader acts. Not where it was
   * saved: near the end of a page it cannot always get back there.
   */
  private keepRow(id: string) {
    const scroller = this.scroller;
    const row = scroller && findRow(scroller, id);
    if (!scroller || !row) return;
    // At the end, the next hold would drop the row for the end.
    this.atEnd.current = false;
    this.seek = null;
    const y = boxOf(row).top - scroller.getBoundingClientRect().top;
    this.place = this.saved = { id, y };
  }

  /** virtua, or `halt`, moved the list. */
  private scripted(from: number, options: unknown, relative: boolean) {
    const scroller = this.scroller;
    if (!scroller) return;
    const to = options as ScrollToOptions | undefined;
    if (to?.behavior === "smooth") {
      const target = relative ? from + (to.top ?? 0) : (to.top ?? from);
      this.glide = { up: target < from };
      this.place = null;
      if (this.jump) this.jump.glided = true;
      this.wait();
    }
    this.known = scroller.scrollTop;
    // The rows for where it went are to be rendered before the paint.
    if (this.sought && !relative) {
      this.sought = false;
      tellVirtua(scroller);
    }
    // virtua has made its own correction; the held row has the last word.
    if (this.place) queueMicrotask(() => this.hold());
  }
}
