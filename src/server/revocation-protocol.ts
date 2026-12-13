// ── Revocation records ─────────────────────────────────────────────────────
// What a sign-out leaves behind and how the revocation registry (a Durable
// Object, realtime/revocation-registry-do) and the Worker talk about it. Kept
// free of Worker imports so the Durable Object can share it.

/** How long a revocation marker is kept: longer than any cached entry lives. */
export const KOVA_REVOCATION_TTL_S = 600;

export interface Marker {
  /** When the revocation happened, ms. Entries cached after it are fine. */
  at: number;
  /** For a user marker: the one session that stays valid. */
  except?: string;
}

export type RevocationKind = "session" | "user";

export interface RevokeRequest {
  readonly kind: RevocationKind;
  readonly id: string;
  /** Epoch ms, this Worker's clock, as in the KV markers. */
  readonly at: number;
  readonly except?: string;
}

export interface CheckRequest {
  /** The session id, when the identity has one. */
  readonly sid?: string;
  readonly uid: string;
}

/** The unexpired markers of a session and of its user. */
export interface CheckResult {
  session?: Marker;
  user?: Marker;
}
