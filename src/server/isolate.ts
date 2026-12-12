// Whether a request runs in a Worker isolate that is serving its first
// request. A WebSocket upgrade is served by a fresh isolate far more often
// than a plain request, and the start-up it pays shows in the connect time.
// `isolateTiming()` is the `Server-Timing` entry that says which it was, so a
// slow connect can be told from a slow Durable Object.

let requests = 0;

/**
 * Counts an invocation and says what it found: `cold` when it is the
 * isolate's first, else `warm`. The Worker entry calls this once per fetch,
 * scheduled and queue invocation, so an isolate warmed by cron or a queue
 * batch is not labelled cold by the first request it serves afterwards. Keep
 * the return value for a request that labels itself after awaiting: reading
 * {@link isolateLabel} then would count requests that arrived meanwhile.
 */
export function noteIsolateRequest(): "cold" | "warm" {
  requests += 1;
  return requests === 1 ? "cold" : "warm";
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
