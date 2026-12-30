import type { ThemeFamily } from "@/lib/theme-preferences";

/** Pictures of the strip, one after the other, and how long each shows. */
interface Beats {
  /** 0 is the plain home mark. */
  pictures: readonly number[];
  ms: readonly number[];
}

/*
 * Yappy's moves on the home button. Every strip (public/icons/home-moves-*)
 * starts with the same six pictures: jaw half shut, shut, wide open, the bone
 * twice on its way in, the bone in his mouth. The special's own ones follow.
 */
const YAP: Beats = { pictures: [1, 2, 1, 3], ms: [70, 70, 70, 200] };
const BONE_IN: Beats = { pictures: [4, 5], ms: [90, 90] };
const BONE_HELD = 6;

interface HomeMoves {
  /** How many pictures the strip has. */
  size: number;
  special: Beats;
  /** The one picture that stands for the special under reduced motion. */
  specialStill: number;
}

/** No cell of the button may flash more than twice in any second. */
export const HOME_MOVES: Record<ThemeFamily, HomeMoves> = {
  // Out to the right, back in from the left.
  default: {
    size: 13,
    special: {
      pictures: [2, 7, 8, 9, 10, 11, 12, 13, 3],
      ms: [70, 60, 60, 60, 140, 60, 60, 60, 220],
    },
    specialStill: 3,
  },
  // Three notes, held long enough that a late frame cannot squeeze the
  // three jaw beats into one second.
  miku: {
    size: 13,
    special: {
      pictures: [7, 8, 9, 10, 11, 12, 13],
      ms: [90, 450, 90, 450, 90, 450, 160],
    },
    specialStill: 10,
  },
  // Down on a thread, a swing, up again.
  spiderman: {
    size: 10,
    special: {
      pictures: [7, 8, 9, 8, 10, 8, 7, 3],
      ms: [140, 260, 360, 200, 360, 260, 140, 220],
    },
    specialStill: 8,
  },
};

export const moveStripSrc = (family: ThemeFamily, scheme: "light" | "dark") =>
  `/icons/home-moves-${family}-${scheme}.png`;

/** The still between two moves. */
const SETTLE_MS = 250;
/** Presses at most this far apart belong to one run. */
const QUICK_MS = 700;
const SPECIAL_AT = 5;
const BONE_AT = 10;
const REDUCED = "(prefers-reduced-motion: reduce)";

type Move = "yap" | "special" | "bone";

/**
 * Plays one move at a time and holds one timer while it does. It knows
 * nothing about navigation or themes: the button acts first, then tells it.
 * With `yapsOnly` presses do not count, so there is no special and no bone.
 */
export function createHomePlayer(
  show: (picture: number) => void,
  yapsOnly = false,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let holdsBone = false;
  let waiting: Move[] = [];
  let presses = 0;
  let lastPress = -Infinity;
  let moves = HOME_MOVES.default;
  let colours: string | undefined;
  let recolours: number[] = [];

  const restless = () =>
    recolours.length === 2 && performance.now() - recolours[0]! < 1000;

  function rest() {
    busy = false;
    document.removeEventListener("visibilitychange", stop);
  }

  /** The still, now. Nothing waits, the count starts again. */
  function stop() {
    clearTimeout(timer);
    rest();
    holdsBone = false;
    waiting = [];
    presses = 0;
    show(0);
  }

  function run({ pictures, ms }: Beats, done: () => void, at = 0) {
    if (at === pictures.length) return done();
    show(pictures[at]!);
    timer = setTimeout(() => run({ pictures, ms }, done, at + 1), ms[at]);
  }

  function hold() {
    rest();
    holdsBone = true;
    waiting = [];
    show(BONE_HELD);
  }

  function settle() {
    show(0);
    timer = setTimeout(() => {
      const next = waiting.shift();
      if (next) play(next);
      else rest();
    }, SETTLE_MS);
  }

  function play(move: Move) {
    busy = true;
    document.addEventListener("visibilitychange", stop);
    const reduced = window.matchMedia?.(REDUCED).matches;
    if (move === "bone") return reduced ? hold() : run(BONE_IN, hold);
    const special = move === "special";
    const still = special
      ? { pictures: [moves.specialStill], ms: [900] }
      : { pictures: [3], ms: [400] };
    run(reduced ? still : special ? moves.special : YAP, settle);
  }

  return {
    stop,
    /**
     * The colours he wears. Two changes within a second end his move, and he
     * stays still until the second is over: a move on top of quick changes
     * would make a third flash.
     */
    wears(next: string) {
      if (colours !== undefined && next !== colours)
        recolours = [...recolours.slice(-1), performance.now()];
      colours = next;
      if (busy && restless()) stop();
    },
    /** Without its pictures (`ready`) a press only counts. */
    press(family: ThemeFamily, ready: boolean) {
      const now = performance.now();
      presses = !yapsOnly && now - lastPress <= QUICK_MS ? presses + 1 : 1;
      lastPress = now;
      if (!ready || holdsBone) return;
      if (restless()) return;
      moves = HOME_MOVES[family];
      if (presses === SPECIAL_AT) waiting.push("special");
      if (presses === BONE_AT) waiting.push("bone");
      if (!busy) play(waiting.shift() ?? "yap");
    },
  };
}
