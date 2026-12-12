// Whether a request runs in a Worker isolate that is serving its first
// request. A WebSocket upgrade is served by a fresh isolate far more often
// than a plain request, and the start-up it pays shows in the connect time.
// `isolateTiming()` is the `Server-Timing` entry that says which it was, so a
// slow connect can be told from a slow Durable Object.

let requests = 0;

/**
 * Counts an invocation; the Worker entry calls this once per fetch, scheduled
 * and queue invocation, so an isolate warmed by cron or a queue batch is not
 * labelled cold by the first request it serves afterwards.
 */
export function noteIsolateRequest(): void {
  requests += 1;
}

/**
 * `cold` for the isolate's first invocation, else `warm`. Read it when the
 * request starts, not after awaiting: later invocations on the same isolate
 * would turn the label warm.
 */
export function isolateLabel(): "cold" | "warm" {
  return requests <= 1 ? "cold" : "warm";
}

/** The label as a `Server-Timing` entry: `isolate;desc="cold"`. */
export function isolateTiming(): string {
  return `isolate;desc="${isolateLabel()}"`;
}
