// ── Request timing ──────────────────────────────────────────────────────────
// One collector per request, filled by the services the route uses (Kova, D1,
// KV, Durable Objects) and written out as a `Server-Timing` header and, for
// Effect routes, one sampled `route.timing` log line.
//
// Where the collector lives:
//  - The Worker entry runs every /api request inside `serveWithTiming`,
//    which makes the collector, keeps it in AsyncLocalStorage (so
//    `getDB()`, the KV cache, Kova and DO calls find it with no request
//    threaded through) and stamps the header on the final response.
//  - The Effect edge (`runRoute`) provides the same collector as a service
//    (`RequestTiming`). `timingFor(request)` returns the entry's collector,
//    so a route is never stamped twice with different numbers.
//  - Outside the entry (tests, scripts) a collector is made per Request on
//    first use, and the legacy response helpers stamp it.
//
// Segments: kova (with desc hit|miss), d1 (desc "N queries", plus ", M
// statements" when a route counted the statements of its batches), kv, live
// (the session liveness entry, desc memo|hit|miss: server/session-liveness), do,
// turn (TURN servers at voice admission), r2, pg (Postgres via Hyperdrive),
// then the message send's own phases (perm: naming a refusal, insert: the
// one batch that checks and stores, fanout; each contains the d1/kv/do time
// spent inside it), then total. A segment shows only when something recorded
// it. Never put tokens, cookies, user ids or SQL in a segment.
//
// Phases: a route that works in steps can time each with `phase` (bootstrap's
// two round trips are `boot1` and `boot2`). A phase shows as its own entry
// after the segments, so it is the wall-clock time of that step alone.
//
// Parallel spans: a segment measured with `begin`/`measure`/`timed` is the
// wall-clock time during which at least one of its spans was in flight, so
// ten queries issued together report their elapsed time once, never the sum
// (which would pass `total`). The d1 count is how many queries ran. `record`
// adds an already measured span as it is and is for sequential work.

// The namespace import keeps any client bundle that reaches this module
// building against Vite's empty browser stub of the built-in.
import * as asyncHooks from "node:async_hooks";
import { Context, Effect, Option } from "effect";

export const TIMING_SEGMENTS = [
  "kova",
  "d1",
  "kv",
  "live",
  "do",
  "turn",
  "r2",
  "pg",
  "perm",
  "insert",
  "fanout",
] as const;
export type TimingSegment = (typeof TIMING_SEGMENTS)[number];

/** What a phase may be called: it is a header token and a log field. */
const PHASE_NAME = /^[a-z][a-z0-9]*$/;

/** Share of requests that log a `route.timing` line. */
export const TIMING_LOG_SAMPLE_RATE = 0.1;

interface Segment {
  /** Finished time: `record`ed spans plus the busy periods that ended. */
  durationMs: number;
  count: number;
  desc?: string;
  /** Spans started with `begin` and not yet ended. */
  open: number;
  /** When `open` last went from 0 to 1. */
  openSince: number;
}

function round(ms: number): number {
  return Math.round(ms * 10) / 10;
}

export class TimingCollector {
  private readonly segments = new Map<TimingSegment, Segment>();
  private readonly phases = new Map<string, number>();
  private readonly held = new Map<string, number>();
  private d1Statements = 0;
  private readonly startedAt: number;

  constructor(readonly now: () => number = () => performance.now()) {
    this.startedAt = now();
  }

  private segment(name: TimingSegment): Segment {
    let segment = this.segments.get(name);
    if (!segment) {
      segment = { durationMs: 0, count: 0, open: 0, openSince: 0 };
      this.segments.set(name, segment);
    }
    return segment;
  }

  /** A "miss" desc sticks: a request that missed once reports a miss. */
  private note(segment: Segment, desc: string | undefined): void {
    if (desc !== undefined && segment.desc !== "miss") segment.desc = desc;
  }

  /** The segment's time so far, counting a busy period still open. */
  private durationOf(segment: Segment): number {
    return (
      segment.durationMs +
      (segment.open > 0 ? Math.max(0, this.now() - segment.openSince) : 0)
    );
  }

  /**
   * Adds one already measured span, as it is. For work that cannot overlap
   * another span of the same segment (the Kova lookup); use `begin` or
   * `measure` otherwise.
   */
  record(name: TimingSegment, durationMs: number, desc?: string): void {
    const segment = this.segment(name);
    segment.durationMs += Math.max(0, durationMs);
    segment.count += 1;
    this.note(segment, desc);
  }

  /**
   * Starts a span and returns the function that ends it (ending twice is
   * harmless). Spans of one segment that overlap count their shared time
   * once: see the header comment.
   */
  begin(name: TimingSegment, desc?: string): () => void {
    const segment = this.segment(name);
    if (segment.open === 0) segment.openSince = this.now();
    segment.open += 1;
    segment.count += 1;
    this.note(segment, desc);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      segment.open -= 1;
      if (segment.open === 0) {
        segment.durationMs += Math.max(0, this.now() - segment.openSince);
      }
    };
  }

  /** Times a promise-returning call, recording it even when it throws. */
  async measure<T>(
    name: TimingSegment,
    run: () => Promise<T>,
    desc?: string,
  ): Promise<T> {
    const end = this.begin(name, desc);
    try {
      return await run();
    } finally {
      end();
    }
  }

  /**
   * Marks a wait that no segment shows while it runs (`kova` and `live` are
   * recorded once done), and returns the function that ends it. Only
   * `openSteps` reads it.
   */
  hold(name: string): () => void {
    this.held.set(name, (this.held.get(name) ?? 0) + 1);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const left = (this.held.get(name) ?? 1) - 1;
      if (left > 0) this.held.set(name, left);
      else this.held.delete(name);
    };
  }

  /** The segments and held waits in progress now, each name once. */
  openSteps(): string[] {
    const open = new Set<string>();
    for (const [name, segment] of this.segments) {
      if (segment.open > 0) open.add(name);
    }
    for (const name of this.held.keys()) open.add(name);
    return [...open];
  }

  /**
   * Notes that `count` statements went to D1 in a batch. A batch is one
   * query however many statements it carries; this is how a route shows
   * how much it folded into one.
   */
  addStatements(count: number): void {
    this.d1Statements += Math.max(0, Math.floor(count));
  }

  /**
   * Times `run` as the phase `name` (lowercase letters and digits), kept
   * apart from the segments; a phase run twice adds up. Recorded even when
   * `run` throws.
   */
  async phase<T>(name: string, run: () => Promise<T>): Promise<T> {
    const startedAt = this.now();
    try {
      return await run();
    } finally {
      if (PHASE_NAME.test(name)) {
        this.phases.set(
          name,
          (this.phases.get(name) ?? 0) + Math.max(0, this.now() - startedAt),
        );
      }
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
          ? `${segment.count} ${segment.count === 1 ? "query" : "queries"}` +
            (this.d1Statements > 0 ? `, ${this.d1Statements} statements` : "")
          : segment.desc;
      parts.push(
        `${name};dur=${round(this.durationOf(segment))}` +
          (desc ? `;desc="${desc}"` : ""),
      );
    }
    for (const [name, durationMs] of this.phases) {
      parts.push(`${name};dur=${round(durationMs)}`);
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
      out[`${name}Ms`] = round(this.durationOf(segment));
      if (name === "d1") {
        out.d1Count = segment.count;
        if (this.d1Statements > 0) out.d1Statements = this.d1Statements;
      } else if (segment.desc) out[`${name}Cache`] = segment.desc;
    }
    for (const [name, durationMs] of this.phases) {
      out[`${name}Ms`] = round(durationMs);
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

/** The collector of the /api request being served, kept across awaits. */
const requestScope =
  typeof asyncHooks.AsyncLocalStorage === "function"
    ? new asyncHooks.AsyncLocalStorage<TimingCollector>()
    : null;

/** The collector of the request being served, from anywhere inside it. */
export function currentTiming(): TimingCollector | undefined {
  return requestScope?.getStore();
}

/**
 * `run`, timed into `name` of the current request. Outside a request it
 * is just `run()`.
 */
export function measureCurrent<T>(
  name: TimingSegment,
  run: () => Promise<T>,
): Promise<T> {
  const timing = currentTiming();
  return timing ? timing.measure(name, run) : run();
}

/**
 * The collector for this request: the one the Worker entry made for it, else
 * one made on first use.
 */
export function timingFor(request: Request): TimingCollector {
  let collector = collectors.get(request);
  if (!collector) {
    collector = currentTiming() ?? new TimingCollector();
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
          const end = timing.begin(name);
          return Effect.ensuring(effect, Effect.sync(end));
        }),
    }),
  );
}

/** `effect`, listed as `name` in the request's `openSteps` while it runs. */
export function held<A, E, R>(
  name: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.flatMap(
    Effect.serviceOption(RequestTiming),
    Option.match({
      onNone: () => effect,
      onSome: (timing) =>
        Effect.suspend(() => {
          const end = timing.hold(name);
          return Effect.ensuring(effect, Effect.sync(end));
        }),
    }),
  );
}

/** The header to send: the route's own entries first, then ours. */
function mergedHeader(
  response: Response,
  timing: TimingCollector,
): { value: string; own: string | null } {
  const current = response.headers.get("Server-Timing");
  const prior = stamped.get(response);
  // What an earlier stamp wrote is ours, not the route's: go back to the
  // entries the route wrote under it (the route is stamped by `runRoute`,
  // then again by the Worker entry with the whole request's numbers).
  const own = prior && prior.value === current ? prior.own : current;
  if (!own) return { value: timing.header(), own: null };
  // A route that timed itself (admission, media) keeps its entries, its
  // `total` and its place at the front; ours add kova, d1 and so on.
  const ours = timing.header({ total: !/(^|,\s*)total;/.test(own) });
  return { value: ours ? `${own}, ${ours}` : own, own };
}

/**
 * What each stamped response was given, with the route's own entries under
 * it, to tell a stamp from a route's header and to stamp again.
 */
const stamped = new WeakMap<Response, { value: string; own: string | null }>();

/**
 * `response` with the request's `Server-Timing` header, after any entries
 * the route wrote itself. A response with immutable headers (a redirect, a
 * proxied fetch) is copied first.
 */
export function withServerTiming(
  response: Response,
  timing: TimingCollector,
): Response {
  const merged = mergedHeader(response, timing);
  try {
    response.headers.set("Server-Timing", merged.value);
    stamped.set(response, merged);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    copy.headers.set("Server-Timing", merged.value);
    stamped.set(copy, merged);
    return copy;
  }
}

/**
 * The legacy helpers' hook: stamps a response when its request is timed.
 * Inside the Worker entry it does nothing: the entry stamps the final
 * response once, with the whole request's numbers.
 */
export function stampServerTiming(
  response: Response,
  request: Request | undefined,
): Response {
  if (currentTiming()) return response;
  const timing = existingTimingFor(request);
  return timing ? withServerTiming(response, timing) : response;
}

/**
 * Runs `serve` for one request with a collector in scope and stamps its
 * response. Only /api requests that are not WebSocket upgrades are timed;
 * anything else goes straight to `serve`.
 */
export function serveWithTiming(
  request: Request,
  serve: () => Promise<Response>,
): Promise<Response> {
  if (!requestScope || request.headers.get("Upgrade")) return serve();
  let isApi = false;
  try {
    isApi = new URL(request.url).pathname.startsWith("/api/");
  } catch {
    // An unparseable URL is not ours to time.
  }
  if (!isApi) return serve();

  const collector = new TimingCollector();
  collectors.set(request, collector);
  return requestScope.run(collector, async () =>
    withServerTiming(await serve(), collector),
  );
}
