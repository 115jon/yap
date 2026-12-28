/**
 * Replaces a media session whose first offer/answer failed. The SFU cannot
 * repeat a lost answer and PartyTracks retries on the same session for ever,
 * so nothing else would get a new one. The patched library calls this (see
 * patches/partytracks@0.0.56.patch).
 *
 * Only a session with no answer yet is replaced, or one that was answered and
 * never connects. One that has connected once is left alone: replacing it
 * would cut everyone's sound.
 *
 * After six failures the tries go on, slowly. They end when the server has
 * refused two offers, and a prepared join gets two sessions only.
 */

/** One request carrying a session's first offer or answer. */
export interface FirstExchangeAttempt {
  /** Aborts the request at this attempt's time limit. */
  readonly signal: AbortSignal;
  /** The server's HTTP status, before its body is read. */
  onStatus(status: number): void;
  /** The answer is applied. */
  done(): void;
  /** Ended without an answer; `refused`: the server said no in its body. */
  failed(refused?: boolean): void;
}

/** What the patched PartyTracks asks of its `firstExchange` option. */
export interface FirstExchange {
  /** The time limit of the next `sessions/new`. */
  sessionLimitMs(): number;
  /**
   * A new peer connection, with the library's own way of replacing it.
   * Returns the teardown.
   */
  watch(peerConnection: RTCPeerConnection, replace: () => void): () => void;
  /** Undefined once the connection has an answer: later exchanges are not ours. */
  begin(
    peerConnection: RTCPeerConnection,
    kind: "push" | "pull",
  ): FirstExchangeAttempt | undefined;
}

/**
 * Why the audio is not connected. "still-trying": session requests continue.
 * "gave-up": no more. "denied": the token was refused (401/403).
 */
export type AudioFailure = "still-trying" | "gave-up" | "denied";

export interface SessionRecoveryOptions {
  /** A join not made yet: two sessions, then no more. */
  prepared?: () => boolean;
  /** The call already connected under another participant id. */
  reconnecting?: boolean;
  /** No push or pull is needed for this listener yet. */
  idle?: () => boolean;
  /** A session is being replaced, before any failure is reported. */
  onReplacing?: () => void;
  /** The audio could not be connected. */
  onFailed?: (failure: AudioFailure) => void;
  /** A session connected after `onFailed`. */
  onRecovered?: () => void;
  random?: () => number;
}

/** About as long as six silent first pushes. Only a notice, never an abort. */
const SESSION_NOTICE_MS = 70_000;
const MAX_SESSIONS = 6;
const MAX_PREPARED_SESSIONS = 2;
const MAX_REFUSALS = 2;
const MAX_DENIALS = 2;
const LIMITS_MS = [6_000, 8_000, 10_000];
/** Before the third session and each one after; the second goes at once. */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000];
const FIRST_WAIT_SPREAD_MS = 300;
/** Between tries after giving up, give or take a quarter. */
const SLOW_WAIT_MS = 30_000;
/** Answered but never connected. Networks without UDP take seconds longer. */
const CONNECT_BACKSTOP_MS = 15_000;

type Failure = "unclear" | "refused" | "denied";

function classify(status: number | undefined, refused: boolean): Failure {
  // An expired or refused token: a new session would not help.
  if (status === 401 || status === 403) return "denied";
  if (
    status === undefined ||
    status === 408 ||
    status === 425 ||
    status === 429 ||
    status >= 500
  ) {
    return "unclear";
  }
  if (status >= 400) return "refused";
  return refused ? "refused" : "unclear";
}

interface Session {
  readonly peerConnection: RTCPeerConnection;
  readonly replace: () => void;
  answered: boolean;
  connected: boolean;
  dropped: boolean;
  backstop: ReturnType<typeof setTimeout> | undefined;
}

export class SessionRecovery implements FirstExchange {
  private current: Session | null = null;
  private failures = 0;
  private refusals = 0;
  private denials = 0;
  /** `sessions/new` requests since the last one that was answered. */
  private requested = 0;
  /** The one pending replacement. */
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** What was reported, until a session connects or it starts over. */
  private lost: AudioFailure | "no-session" | null = null;
  private connectedOnce: boolean;
  private notice: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly options: SessionRecoveryOptions = {}) {
    this.connectedOnce = options.reconnecting ?? false;
  }

  /** The audio could not be connected and has not connected since. */
  get failed(): boolean {
    return this.lost !== null;
  }

  sessionLimitMs(): number {
    if (!this.requested) this.waitForSession();
    return this.limitMs(this.failures + this.requested++);
  }

  private waitForSession(): void {
    if (
      this.connectedOnce ||
      this.disposed ||
      this.notice !== undefined ||
      !this.options.onFailed ||
      this.options.prepared?.()
    )
      return;
    this.notice = setTimeout(() => {
      if (this.lost) return;
      this.lost = "no-session";
      this.options.onFailed?.("still-trying");
    }, SESSION_NOTICE_MS);
  }

  watch(peerConnection: RTCPeerConnection, replace: () => void): () => void {
    clearTimeout(this.notice);
    this.notice = undefined;
    this.requested = 0;
    this.denials = 0;
    const session: Session = {
      peerConnection,
      replace,
      answered: false,
      connected: false,
      dropped: false,
      backstop: undefined,
    };
    this.current = session;
    // With no tracks there will be no ICE connection to wait for.
    if (this.lost === "no-session" && this.options.idle?.()) {
      this.lost = null;
      this.options.onRecovered?.();
    }
    const onState = () => {
      if (peerConnection.connectionState !== "connected") return;
      this.connectedOnce = true;
      session.connected = true;
      clearTimeout(session.backstop);
      this.failures = 0;
      this.refusals = 0;
      if (this.lost) {
        this.lost = null;
        this.options.onRecovered?.();
      }
    };
    peerConnection.addEventListener("connectionstatechange", onState);
    return () => {
      clearTimeout(session.backstop);
      peerConnection.removeEventListener("connectionstatechange", onState);
      if (this.current !== session) return;
      clearTimeout(this.timer);
      this.current = null;
    };
  }

  begin(
    peerConnection: RTCPeerConnection,
    kind: "push" | "pull",
  ): FirstExchangeAttempt | undefined {
    const session = this.current;
    if (
      session?.peerConnection !== peerConnection ||
      this.disposed ||
      session.answered ||
      session.connected ||
      session.dropped
    ) {
      return undefined;
    }
    const controller = new AbortController();
    const limit = setTimeout(
      () => controller.abort(),
      this.limitMs(this.failures),
    );
    let status: number | undefined;
    let open = true;
    const close = () => {
      if (!open) return false;
      open = false;
      clearTimeout(limit);
      return !this.disposed;
    };
    return {
      signal: controller.signal,
      onStatus: (next) => {
        status = next;
      },
      done: () => {
        if (!close()) return;
        session.answered = true;
        this.denials = 0;
        if (session.connected) return;
        session.backstop = setTimeout(
          () => this.drop(session, "unclear"),
          CONNECT_BACKSTOP_MS,
        );
      },
      failed: (refused = false) => {
        if (!close()) return;
        const failure = classify(status, refused);
        if (failure === "denied") {
          // A known refusal ends a wait for the initial session.
          if (
            ++this.denials === MAX_DENIALS &&
            (!this.lost || this.lost === "no-session")
          ) {
            this.report("denied");
          }
          return;
        }
        this.denials = 0;
        // A refused pull is about that track, not about the session.
        if (failure === "refused" && kind === "pull") return;
        this.drop(session, failure);
      },
    };
  }

  /**
   * The network or the voice socket is back, or a prepared session was
   * claimed: the quick round again, at once if a replacement was waiting.
   * True when no try was coming by itself and it now starts over.
   */
  restart(): boolean {
    // A claimed standby can already have a request in flight.
    if (this.requested) this.waitForSession();
    this.failures = 0;
    this.refusals = 0;
    this.denials = 0;
    const startsOver = this.lost === "gave-up" || this.lost === "denied";
    if (startsOver) this.lost = null;
    this.replaceDropped();
    return startsOver;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.notice);
    clearTimeout(this.timer);
    clearTimeout(this.current?.backstop);
    this.current = null;
  }

  private limitMs(attempt: number): number {
    return LIMITS_MS[Math.min(attempt, LIMITS_MS.length - 1)];
  }

  private replaceDropped(): void {
    const session = this.current;
    if (!session?.dropped) return;
    clearTimeout(this.timer);
    this.current = null;
    session.replace();
  }

  private replaceIn(ms: number): void {
    this.timer = setTimeout(() => this.replaceDropped(), ms);
  }

  private drop(session: Session, failure: "unclear" | "refused"): void {
    if (this.disposed || session.dropped || session.connected) return;
    session.dropped = true;
    clearTimeout(session.backstop);
    // Requests queued behind this one now fail at once. close() fires no
    // event, so the library does not rebuild until replace().
    session.peerConnection.close();
    this.failures += 1;
    if (failure === "refused") this.refusals += 1;
    const prepared = this.options.prepared?.() ?? false;
    const refused = this.refusals >= MAX_REFUSALS;
    const random = this.options.random ?? Math.random;
    const max = prepared ? MAX_PREPARED_SESSIONS : MAX_SESSIONS;
    if (!refused && this.failures < max) {
      this.replaceIn(
        this.failures === 1
          ? random() * FIRST_WAIT_SPREAD_MS
          : WAITS_MS[Math.min(this.failures - 2, WAITS_MS.length - 1)] *
              (0.5 + random()),
      );
      if (!this.lost) this.options.onReplacing?.();
      return;
    }
    const failed = refused || prepared ? "gave-up" : "still-trying";
    if (failed === "still-trying") {
      this.replaceIn(SLOW_WAIT_MS * (0.75 + random() / 2));
    }
    this.report(failed);
  }

  private report(failure: AudioFailure): void {
    if (
      this.lost === failure ||
      (this.lost === "no-session" && failure === "still-trying")
    )
      return;
    this.lost = failure;
    this.options.onFailed?.(failure);
  }
}
