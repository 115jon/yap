import { resumeSoundContext } from "@/lib/sounds";
import { prewarmCaptureAudioContext } from "./capture-audio-context";
import { vadWorkletUrl } from "./vad";

// ── Audio Context Prewarming ──────────────────────────────────────────────
// Chrome requires AudioContext.resume() to be called during a user gesture.
// For calls, the SFU connects asynchronously after a gateway event (outside
// any gesture). prewarmAudioContext() should be called from the Accept/Call
// button click handler so the context is created in "running" state.
let _prewarmedContext: AudioContext | null = null;
let _prewarmedContextCleanupTimer: ReturnType<typeof setTimeout> | null = null;
const PREWARMED_CONTEXT_LIFETIME_MS = 10_000;

export function createPlaybackAudioContext(): AudioContext {
  return new AudioContext({ latencyHint: "interactive" });
}

function clearPrewarmedContextCleanupTimer(): void {
  if (_prewarmedContextCleanupTimer !== null) {
    clearTimeout(_prewarmedContextCleanupTimer);
    _prewarmedContextCleanupTimer = null;
  }
}

/** Dispose a prewarmed context that was not consumed by a voice session. */
export function disposePrewarmedAudioContext(): void {
  clearPrewarmedContextCleanupTimer();
  const context = _prewarmedContext;
  _prewarmedContext = null;
  if (context && context.state !== "closed") {
    context.close().catch(() => {});
  }
}

export function takePrewarmedAudioContext(): AudioContext | null {
  const context = _prewarmedContext;
  if (!context || context.state === "closed") {
    disposePrewarmedAudioContext();
    return null;
  }
  clearPrewarmedContextCleanupTimer();
  _prewarmedContext = null;
  return context;
}

/**
 * Create and resume an AudioContext during a user gesture (click/tap).
 * The AudioPipeline will reuse this context instead of creating a new
 * suspended one. Call this from call Accept/Initiate and voice-join clicks.
 *
 * Also resumes the sound effects AudioContext and the outbound capture
 * context (noise gate / RNNoise) so a single user gesture unlocks ALL
 * audio — preventing the double "Interaction Required" modal.
 */
export function prewarmAudioContext(): void {
  try {
    if (!_prewarmedContext || _prewarmedContext.state === "closed") {
      disposePrewarmedAudioContext();
      _prewarmedContext = createPlaybackAudioContext();
    }
    clearPrewarmedContextCleanupTimer();
    _prewarmedContextCleanupTimer = setTimeout(
      disposePrewarmedAudioContext,
      PREWARMED_CONTEXT_LIFETIME_MS,
    );
    _prewarmedContext.resume().catch(() => {});
    // Unify: also resume the sound effects context during this gesture
    resumeSoundContext().catch(() => {});
    // And the outbound capture context the microphone gate is built on, so
    // the gate starts running instead of publishing a suspended graph.
    prewarmCaptureAudioContext([vadWorkletUrl()]);
  } catch {
    /* AudioContext unavailable */
  }
}
