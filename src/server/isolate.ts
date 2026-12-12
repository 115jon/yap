// Whether a request runs in a Worker isolate that is serving its first
// request. A WebSocket upgrade is served by a fresh isolate far more often
// than a plain request, and the start-up it pays shows in the connect time.
// `isolateTiming()` is the `Server-Timing` entry that says which it was, so a
// slow connect can be told from a slow Durable Object.

let requests = 0;

/** Counts a request; the Worker entry calls this once per request. */
export function noteIsolateRequest(): void {
  requests += 1;
}

/** `isolate;desc="cold"` for the isolate's first request, else `"warm"`. */
export function isolateTiming(): string {
  return `isolate;desc="${requests <= 1 ? "cold" : "warm"}"`;
}
