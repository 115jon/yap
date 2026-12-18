import type { ApiHistoryEntry } from "partytracks/client";
import { describe, expect, it } from "vitest";
import {
  observePartyTracksApiPhases,
  type PartyTracksApiPhase,
} from "../partytracks-api-phases";
import type { PartyTracksApiHistory } from "../partytracks-pull-errors";

/** PartyTracks' History as 0.0.56 ships it: append, then a bare event. */
class FakeHistory extends EventTarget implements PartyTracksApiHistory {
  readonly entries: ApiHistoryEntry[] = [];

  log(entry: ApiHistoryEntry): void {
    this.entries.push(entry);
    this.dispatchEvent(new CustomEvent("logentry"));
  }
}

const BASE = "/api/channels/room/partytracks/sessions/L";
const TRACKS_NEW = `${BASE}/tracks/new?`;
const RENEGOTIATE = `${BASE}/renegotiate?`;

function observe(history: FakeHistory) {
  const phases: Array<[PartyTracksApiPhase, number | undefined]> = [];
  const stop = observePartyTracksApiPhases(history, (phase, detail) =>
    phases.push([phase, detail.tracks]),
  );
  return { phases, stop };
}

const remote = { location: "remote", trackName: "a", sessionId: "J" };

describe("observePartyTracksApiPhases", () => {
  it("marks a pull's tracks/new and renegotiate in order", () => {
    const history = new FakeHistory();
    const { phases } = observe(history);

    history.log({
      type: "request",
      method: "POST",
      endpoint: TRACKS_NEW,
      body: { tracks: [remote, { ...remote, trackName: "b" }] },
    });
    history.log({
      type: "response",
      endpoint: TRACKS_NEW,
      body: { requiresImmediateRenegotiation: true },
    });
    history.log({
      type: "request",
      method: "PUT",
      endpoint: RENEGOTIATE,
      body: { sessionDescription: { type: "answer", sdp: "v=0" } },
    });
    history.log({ type: "response", endpoint: RENEGOTIATE, body: {} });

    expect(phases).toEqual([
      ["pull:tracks-new-start", 2],
      ["pull:tracks-new-end", undefined],
      ["pull:renegotiate-start", undefined],
      ["pull:renegotiate-end", undefined],
    ]);
  });

  it("names a push's round trips as a push, and the next pull as a pull", () => {
    const history = new FakeHistory();
    const { phases } = observe(history);

    history.log({
      type: "request",
      method: "POST",
      endpoint: TRACKS_NEW,
      body: {
        sessionDescription: { type: "offer", sdp: "v=0" },
        tracks: [{ location: "local", trackName: "mic", mid: "0" }],
      },
    });
    history.log({ type: "response", endpoint: TRACKS_NEW, body: {} });
    history.log({ type: "request", method: "PUT", endpoint: RENEGOTIATE });
    history.log({ type: "response", endpoint: RENEGOTIATE, body: {} });
    history.log({
      type: "request",
      method: "POST",
      endpoint: TRACKS_NEW,
      body: { tracks: [remote] },
    });

    expect(phases.map(([phase]) => phase)).toEqual([
      "push:tracks-new-start",
      "push:tracks-new-end",
      "push:renegotiate-start",
      "push:renegotiate-end",
      "pull:tracks-new-start",
    ]);
  });

  it("ignores other endpoints and stops after unsubscribe", () => {
    const history = new FakeHistory();
    const { phases, stop } = observe(history);

    history.log({
      type: "request",
      method: "POST",
      endpoint: `${BASE}/tracks/close?`,
      body: {},
    });
    history.log({
      type: "request",
      method: "POST",
      endpoint: "/api/channels/room/partytracks/sessions/new?",
    });
    expect(phases).toEqual([]);

    stop();
    history.log({
      type: "request",
      method: "POST",
      endpoint: TRACKS_NEW,
      body: { tracks: [remote] },
    });
    expect(phases).toEqual([]);
  });
});
