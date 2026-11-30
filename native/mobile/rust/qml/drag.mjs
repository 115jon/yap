// The numbers behind DragSettle.qml: how a surface under a finger moves,
// and where and how it comes to rest. Positions are in px (dp), speeds in
// px/s, times in ms unless said otherwise. Plain ES, no Qt: Vitest runs it
// (drag.test.ts).

// The settle's spring: critically damped, about 290 ms for a whole screen.
export const OMEGA = 34;
// DESIGN.md: no motion over 300 ms. What is left of a screen by then is
// under half a px.
export const LONGEST = 0.3;
// A lift carries on for this long at its speed: where it ends decides.
export const CARRY = 0.2;
// A finger's speed is read over its last samples, and is none once it has
// stood still for this long (as Android's VelocityTracker).
export const WINDOW = 80;
export const STOPPED = 40;

// The speed at `now` from samples { t, at }, oldest first: the slope of the
// line that fits the window's samples best.
export function velocity(samples, now) {
  const last = samples[samples.length - 1];
  if (!last || now - last.t > STOPPED) return 0;
  let n = 0;
  let t = 0;
  let at = 0;
  let tt = 0;
  let tat = 0;
  for (let i = samples.length - 1; i >= 0; --i) {
    const dt = samples[i].t - last.t;
    if (dt < -WINDOW) break;
    const da = samples[i].at - last.at;
    n += 1;
    t += dt;
    at += da;
    tt += dt * dt;
    tat += dt * da;
  }
  const spread = n * tt - t * t;
  return spread > 0 ? ((n * tat - t * at) / spread) * 1000 : 0;
}

// The finger's speed at a lift. Android's reading (`android`, null for
// none) belongs to a drag that touch events carried: `since` is the touch
// clock when the drag began, `touchNow` its reading at the lift, and they
// differ only if a touch event came in between. A mouse or a stylus
// delivers none, and the reading left over from the last touch is not
// theirs: its samples are read on the wall clock (`w`) instead.
export function liftSpeed(samples, since, touchNow, wallNow, android) {
  if (touchNow === since) {
    return velocity(
      samples.map((sample) => ({ t: sample.w, at: sample.at })),
      wallNow,
    );
  }
  return android !== null ? android : velocity(samples, touchNow);
}

// Where a drag counts from: its threshold's travel moves nothing, what the
// finger went past it does (a frame's step often lands well past it).
export function origin(press, now, threshold) {
  const moved = now - press;
  return press + Math.sign(moved) * Math.min(Math.abs(moved), threshold);
}

// Past an end: half the finger's speed, then ever less, never `limit` px.
export function resist(past, limit) {
  if (limit <= 0 || past <= 0) return 0;
  return limit * (1 - 1 / (1 + past / (2 * limit)));
}

// The travel that put a surface `shown` px past its end.
export function unresist(shown, limit) {
  if (shown <= 0 || shown >= limit) return 0;
  return 2 * limit * (1 / (1 - shown / limit) - 1);
}

// Between the ends as the finger has it; past `high`, held back by `give`.
export function bound(at, low, high, give) {
  return at > high ? high + resist(at - high, give) : Math.max(low, at);
}

// The stop (an index into `stops`, ascending) a surface that was at
// stops[from] goes to when let go at `at` with `speed`: as far as its
// carried end point has come past `commit` of the way to the next stop.
// A fling never goes back on itself.
export function pick(stops, from, at, speed, commit, fling) {
  const end = at + speed * CARRY;
  const way = Math.sign(end - stops[from]);
  let to = from;
  while (
    way !== 0 &&
    to + way >= 0 &&
    to + way < stops.length &&
    (end - stops[to]) * way > commit * Math.abs(stops[to + way] - stops[to])
  ) {
    to += way;
  }
  if (speed >= fling) {
    const next = stops.findIndex((stop) => stop > at + 0.5);
    if (next >= 0) to = Math.max(to, next);
  } else if (speed <= -fling) {
    for (let i = stops.length - 1; i >= 0; --i) {
      if (stops[i] < at - 0.5) {
        to = Math.min(to, i);
        break;
      }
    }
  }
  return to;
}

// The spring after `dt` s (exact, so frames of any length agree), and
// whether it is there: near enough, past the target (no bounce) or out of
// time. `side` is the side of the target it set off from, `elapsed` the
// time with this step.
export function step(at, speed, target, side, elapsed, dt) {
  const x = at - target;
  const c = speed + OMEGA * x;
  const decay = Math.exp(-OMEGA * dt);
  const nextX = (x + c * dt) * decay;
  const nextSpeed = (speed - OMEGA * c * dt) * decay;
  const near = Math.abs(nextX) < 0.5 && Math.abs(nextSpeed) < 20;
  if (Math.sign(nextX) !== side || near || elapsed >= LONGEST) {
    return { at: target, speed: 0, done: true };
  }
  return { at: target + nextX, speed: nextSpeed, done: false };
}
