// ── Request timing ──────────────────────────────────────────────────────────
// One collector per request, filled by the services the route uses (Kova, D1,
// Durable Objects) and written out as a `Server-Timing` header and one
// sampled `route.timing` log line. No AsyncLocalStorage: the Effect edge
// provides the collector as a service (`RequestTiming`), and code outside it
// (legacy `requireAuth`) finds the same collector by Request (`timingFor`).
//
// Segments: kova (with desc hit|miss), d1 (sum, desc "N queries"), kv, do,
// r2, total. A segment shows only when something recorded it. Never put
// tokens, cookies, user ids or SQL in a segment.

import { Context, Effect, Option } from "effect";

export const TIMING_SEGMENTS = ["kova", "d1", "kv", "do", "r2"] as const;
export type TimingSegment = (typeof TIMING_SEGMENTS)[number];

/** Share of requests that log a `route.timing` line. */
export const TIMING_LOG_SAMPLE_RATE = 0.1;

interface Segment {
  durationMs: number;
  count: number;
  desc?: string;
}

function round(ms: number): number {
  return Math.round(ms * 10) / 10;
}

export class TimingCollector {
  private readonly segments = new Map<TimingSegment, Segment>();
  private readonly startedAt: number;

  constructor(readonly now: () => number = () => performance.now()) {
    this.startedAt = now();
  }

  /**
   * Adds one measured span. A `desc` of "miss" sticks: a request that
   * missed the session cache once reports a miss, whatever came after.
   */
  record(name: TimingSegment, durationMs: number, desc?: string): void {
    const segment = this.segments.get(name) ?? { durationMs: 0, count: 0 };
    segment.durationMs += Math.max(0, durationMs);
    segment.count += 1;
    if (desc !== undefined && segment.desc !== "miss") segment.desc = desc;
    this.segments.set(name, segment);
  }

  /** Times a promise-returning call, recording it even when it throws. */
  async measure<T>(
    name: TimingSegment,
    run: () => Promise<T>,
    desc?: string,
  ): Promise<T> {
    const start = this.now();
    try {
      return await run();
    } finally {
      this.record(name, this.now() - start, desc);
    }
  }

  totalMs(): number {
    return this.now() - this.startedAt;
  }

  /** The `Server-Timing` header value. */
  header(options: { total?: boolean } = {}): string {
    const parts: string[] = [];
    for (const name of TIMING_SEGMENTS) {
      const segment = this.segments.get(name);
      if (!segment) continue;
      const desc =
        name === "d1"
          ? `${segment.count} ${segment.count === 1 ? "query" : "queries"}`
          : segment.desc;
      parts.push(
        `${name};dur=${round(segment.durationMs)}` +
          (desc ? `;desc="${desc}"` : ""),
      );
    }
    if (options.total !== false) {
      parts.push(`total;dur=${round(this.totalMs())}`);
    }
    return parts.join(", ");
  }

  /** The same numbers as one flat object, for the `route.timing` log line. */
  fields(): Record<string, number | string> {
    const out: Record<string, number | string> = {};
    for (const name of TIMING_SEGMENTS) {
      const segment = this.segments.get(name);
      if (!segment) continue;
      out[`${name}Ms`] = round(segment.durationMs);
      if (name === "d1") out.d1Count = segment.count;
      else if (segment.desc) out[`${name}Cache`] = segment.desc;
    }
    out.totalMs = round(this.totalMs());
    return out;
  }
}

/** The request's collector, provided by `runRoute`. */
export class RequestTiming extends Context.Service<
  RequestTiming,
  TimingCollector
>()("ralph-meet/server/RequestTiming") {}

const collectors = new WeakMap<Request, TimingCollector>();

/** The collector for this request, made on first use. */
export function timingFor(request: Request): TimingCollector {
  let collector = collectors.get(request);
  if (!collector) {
    collector = new TimingCollector();
    collectors.set(request, collector);
  }
  return collector;
}

/** The request's collector when one exists (never makes one). */
export function existingTimingFor(
  request: Request | undefined,
): TimingCollector | undefined {
  return request ? collectors.get(request) : undefined;
}

/** `effect`, timed into `name` when the request has a collector. */
export function timed<A, E, R>(
  name: TimingSegment,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.flatMap(
    Effect.serviceOption(RequestTiming),
    Option.match({
      onNone: () => effect,
      onSome: (timing) =>
        Effect.suspend(() => {
          const start = timing.now();
          return Effect.ensuring(
            effect,
            Effect.sync(() => timing.record(name, timing.now() - start)),
          );
        }),
    }),
  );
}

/** The header to send: the route's own entries first, then ours. */
function mergedHeader(response: Response, timing: TimingCollector): string {
  const own = response.headers.get("Server-Timing");
  // Nothing of the route's, or only what an earlier stamp wrote: replace it.
  if (!own || stamped.get(response) === own) return timing.header();
  // A route that timed itself (admission, media) keeps its entries, its
  // `total` and its place at the front; ours add kova, d1 and so on.
  const ours = timing.header({ total: !/(^|,\s*)total;/.test(own) });
  return ours ? `${own}, ${ours}` : own;
}

/** What each stamped response was given, to tell it from a route's own. */
const stamped = new WeakMap<Response, string>();

/**
 * `response` with the request's `Server-Timing` header, after any entries
 * the route wrote itself. A response with immutable headers (a redirect, a
 * proxied fetch) is copied first.
 */
export function withServerTiming(
  response: Response,
  timing: TimingCollector,
): Response {
  const value = mergedHeader(response, timing);
  try {
    response.headers.set("Server-Timing", value);
    stamped.set(response, value);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    copy.headers.set("Server-Timing", value);
    stamped.set(copy, value);
    return copy;
  }
}

/** The legacy helpers' hook: stamps a response when its request is timed. */
export function stampServerTiming(
  response: Response,
  request: Request | undefined,
): Response {
  const timing = existingTimingFor(request);
  return timing ? withServerTiming(response, timing) : response;
}
