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
  /** What a press of Home plays, if not the yap, and its one still picture. */
  press?: Beats;
  pressStill?: number;
  /** Held while a mouse rests on Home. */
  hover?: number;
  special: Beats;
  /** The one picture that stands for the special under reduced motion. */
  specialStill: number;
}

/** On its own no move may flash a cell more than twice in any second. */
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
  // The neck stretches; the hat flies once around his head.
  sunhat: {
    size: 18,
    press: { pictures: [7, 8], ms: [80, 260] },
    pressStill: 8,
    hover: 9,
    special: {
      pictures: [10, 11, 12, 13, 14, 15, 16, 17, 10, 18, 3],
      ms: [90, 140, 140, 140, 140, 140, 140, 140, 90, 90, 220],
    },
    specialStill: 10,
  },
  // His hair stands up; gold with an aura; a brighter form that fades.
  charge: {
    size: 15,
    press: {
      pictures: [7, 8, 9, 8, 10, 11],
      ms: [80, 260, 260, 260, 120, 100],
    },
    pressStill: 10,
    hover: 11,
    special: {
      pictures: [7, 8, 12, 13, 12, 13, 12, 13, 14, 15, 10, 11],
      ms: [80, 200, 340, 340, 340, 340, 340, 340, 240, 240, 240, 120],
    },
    specialStill: 12,
  },
  // Hearts rise; the bow comes undone, flutters and ties itself again.
  ribbon: {
    size: 20,
    press: {
      pictures: [7, 8, 9, 10, 11, 12, 13],
      ms: [70, 70, 70, 130, 120, 120, 120],
    },
    pressStill: 11,
    hover: 20,
    special: {
      pictures: [14, 15, 16, 15, 17, 18, 19],
      ms: [110, 300, 300, 300, 130, 110, 220],
    },
    specialStill: 15,
  },
  // Stars leave the hat; a spell turns him teal and wears off.
  wizard: {
    size: 18,
    press: { pictures: [7, 8, 9, 10, 11], ms: [130, 100, 110, 130, 110] },
    pressStill: 7,
    hover: 18,
    special: {
      pictures: [12, 13, 14, 15, 16, 17, 15, 14, 13, 3],
      ms: [140, 120, 120, 200, 260, 260, 300, 120, 120, 220],
    },
    specialStill: 15,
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
/**
 * From a tip to the special's second picture. Tip, click and special would
 * make a third flash in one second; 100 ms are to spare for a late frame.
 */
const AFTER_TIP_MS = 1100;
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
  let tipped = false;
  let tippedAt = -Infinity;
  let stillSince = -Infinity;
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
    tipped = false;
    stillSince = performance.now();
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

  function special(): Beats {
    const { pictures, ms } = moves.special;
    const wait = tippedAt + AFTER_TIP_MS - performance.now();
    return { pictures, ms: [Math.max(ms[0]!, wait), ...ms.slice(1)] };
  }

  function play(move: Move) {
    busy = true;
    tipped = false;
    document.addEventListener("visibilitychange", stop);
    const reduced = window.matchMedia?.(REDUCED).matches;
    if (move === "bone") return reduced ? hold() : run(BONE_IN, hold);
    const own = !yapsOnly && moves.press;
    const still =
      move === "special"
        ? { pictures: [moves.specialStill], ms: [900] }
        : { pictures: [(own && moves.pressStill) || 3], ms: [400] };
    if (reduced) return run(still, settle);
    run(move === "special" ? special() : own || YAP, settle);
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
      if (tipped || (busy && restless())) stop();
    },
    /**
     * A mouse came in. He tips until it leaves, a press, new colours or a
     * hidden page, and not within a second after he last came to rest.
     */
    hover(family: ThemeFamily, ready: boolean) {
      const tip = HOME_MOVES[family].hover;
      if (!tip || !ready || busy || tipped || holdsBone || restless()) return;
      if (performance.now() - stillSince < 1000) return;
      tipped = true;
      tippedAt = performance.now();
      document.addEventListener("visibilitychange", stop);
      show(tip);
    },
    leave() {
      if (tipped) stop();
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
