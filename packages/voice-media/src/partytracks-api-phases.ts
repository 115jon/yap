import type { ApiHistoryEntry } from "partytracks/client";
import {
  isTracksNewEndpoint,
  pulledTracksOf,
  type PartyTracksApiHistory,
} from "./partytracks-pull-errors";

/**
 * The SFU round trips of a negotiation, as PartyTracks makes them: a
 * tracks/new request (an offer back for a pull, or for a push) and the
 * renegotiate that answers it.
 */
export type PartyTracksApiPhase =
  | "pull:tracks-new-start"
  | "pull:tracks-new-end"
  | "pull:renegotiate-start"
  | "pull:renegotiate-end"
  | "push:tracks-new-start"
  | "push:tracks-new-end"
  | "push:renegotiate-start"
  | "push:renegotiate-end";

export interface PartyTracksApiPhaseDetail {
  /** Tracks the request asks for (tracks/new only). */
  readonly tracks?: number;
}

function isRenegotiateEndpoint(endpoint: string): boolean {
  return /\/sessions\/[^/?]+\/renegotiate(?:\?|$)/.test(endpoint);
}

/**
 * Reports each tracks/new and renegotiate request and response, as they
 * happen, for latency marks. PartyTracks keeps pushes and pulls in one FIFO
 * task queue and renegotiates right after the tracks/new that needs it, so a
 * renegotiate belongs to the tracks/new before it. Reads PartyTracks' own API
 * log; nothing is added to the request path. Returns the unsubscribe.
 */
export function observePartyTracksApiPhases(
  history: PartyTracksApiHistory,
  onPhase: (
    phase: PartyTracksApiPhase,
    detail: PartyTracksApiPhaseDetail,
  ) => void,
): () => void {
  let kind: "pull" | "push" = "push";
  const onEntry = (event: Event) => {
    const entry =
      (event as Event & { entry?: ApiHistoryEntry }).entry ??
      history.entries.at(-1);
    if (!entry) return;
    const edge = entry.type === "request" ? "start" : "end";
    if (isTracksNewEndpoint(entry.endpoint)) {
      if (entry.type === "request") {
        const pulled = pulledTracksOf(entry.body);
        kind = pulled.length > 0 ? "pull" : "push";
        const asked = (entry.body as { tracks?: unknown[] } | undefined)
          ?.tracks;
        onPhase(`${kind}:tracks-new-start`, {
          tracks: Array.isArray(asked) ? asked.length : undefined,
        });
        return;
      }
      onPhase(`${kind}:tracks-new-end`, {});
      return;
    }
    if (isRenegotiateEndpoint(entry.endpoint)) {
      onPhase(`${kind}:renegotiate-${edge}`, {});
    }
  };
  history.addEventListener("logentry", onEntry);
  return () => history.removeEventListener("logentry", onEntry);
}
