/**
 * `AbortSignal.any`: aborted as soon as any of `signals` is, with its reason.
 * Browsers before Safari 17.4, Chrome 116 and Firefox 124 lack it, and
 * calling it there throws on every request, so this falls back to a
 * controller that follows the signals and lets go of them once one fires.
 */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const controller = new AbortController();
  const fired = signals.find((signal) => signal.aborted);
  if (fired) {
    controller.abort(fired.reason);
    return controller.signal;
  }
  function onAbort(this: AbortSignal) {
    for (const signal of signals) signal.removeEventListener("abort", onAbort);
    controller.abort(this.reason);
  }
  for (const signal of signals) signal.addEventListener("abort", onAbort);
  return controller.signal;
}
