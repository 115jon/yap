import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SFUClient, type SFUClientOptions } from "../../sfu-client";
import {
  clashingSendCodecs,
  installDistinctSendPayloadTypes,
} from "../send-payload-types";

// A PartyTracks that only hands out peer connections, under the real transport.
const media = vi.hoisted(() => ({
  connect: (_: RTCPeerConnection): void => {},
}));
vi.mock("partytracks/client", async (importOriginal) => {
  const { Subject } = await import("rxjs");
  return {
    ...(await importOriginal<typeof import("partytracks/client")>()),
    PartyTracks: class {
      peerConnection$ = new Subject<RTCPeerConnection>();
      session$ = new Subject();
      peerConnectionState$ = new Subject();
      constructor() {
        media.connect = (pc) => this.peerConnection$.next(pc);
      }
    },
  };
});

// The offers are written by hand, down to the lines the module reads. The
// numbers of the reported clash are real: the received video has 125 = H264 and
// 99 = an H264 rtx, where Firefox's own video has 125 = an rtx and 99 = AV1.

type Kind = "audio" | "video";

interface Payload {
  pt: number;
  map: string;
  fmtp?: string;
}

const h264 = (mode: 0 | 1) =>
  `level-asymmetry-allowed=1;${mode ? "packetization-mode=1;" : ""}profile-level-id=42e01f`;

const video = (pt: number, map: string, rtx: number, fmtp?: string) => [
  { pt, map: `${map}/90000`, fmtp },
  { pt: rtx, map: "rtx/90000", fmtp: `apt=${pt}` },
];

const VP8 = video(120, "VP8", 124);
const VP9 = video(121, "VP9", 125);
const H264 = video(126, "H264", 127, h264(1));
const H264_MODE0 = video(97, "H264", 98, h264(0));
const AV1 = video(99, "AV1", 100);
const FIREFOX_VIDEO = [...VP8, ...VP9, ...H264, ...H264_MODE0, ...AV1];
const RECEIVED_VIDEO = video(125, "H264", 99, h264(1));
const OPUS = { pt: 109, map: "opus/48000/2" };
const TELEPHONE = { pt: 101, map: "telephone-event/8000" };

const codec = (mimeType: string, sdpFmtpLine?: string) =>
  ({ mimeType, clockRate: 90000, sdpFmtpLine }) as RTCRtpCodec;

const CAPABILITIES: Record<Kind, RTCRtpCodec[]> = {
  audio: [codec("audio/opus"), codec("audio/telephone-event")],
  video: [
    codec("video/VP8"),
    codec("video/rtx"),
    codec("video/VP9"),
    // Written in another order than in the offer, as a browser may.
    codec("video/H264", `profile-level-id=42e01f;packetization-mode=1`),
    codec("video/H264", `profile-level-id=42e01f`),
    codec("video/AV1"),
  ],
};

function stubCapabilities(capabilities = CAPABILITIES) {
  const getCapabilities = (kind: Kind) => ({ codecs: capabilities[kind] });
  vi.stubGlobal("RTCRtpSender", { getCapabilities });
  vi.stubGlobal("RTCRtpReceiver", { getCapabilities });
}

function fakeTransceiver(kind: Kind, mid: string | null) {
  const transceiver = {
    mid,
    direction: "sendonly",
    receiver: { track: { kind } },
    preferences: undefined as RTCRtpCodec[] | undefined,
    setCodecPreferences: vi.fn((codecs: RTCRtpCodec[]) => {
      transceiver.preferences = codecs;
    }),
  };
  return transceiver;
}

type FakeTransceiver = ReturnType<typeof fakeTransceiver>;

interface Line {
  mid: string;
  kind: Kind;
  codecs: Payload[];
  /** Our transceiver; a section without one is received. */
  by?: FakeTransceiver;
}

const nameOf = (map: string) => map.split("/")[0]?.toLowerCase();
const mode = (fmtp = "") => fmtp.includes("packetization-mode=1");

/** What an offer lists for a section once preferences are set. */
function listed({ codecs, by }: Line): Payload[] {
  if (!by?.preferences) return codecs;
  return by.preferences.flatMap((preferred) => {
    const name = preferred.mimeType.split("/")[1]?.toLowerCase();
    if (name === "rtx") return [];
    return codecs
      .filter(
        (payload) =>
          nameOf(payload.map) === name &&
          (name !== "h264" ||
            mode(payload.fmtp) === mode(preferred.sdpFmtpLine)),
      )
      .flatMap((payload) => [
        payload,
        ...codecs.filter((rtx) => rtx.fmtp === `apt=${payload.pt}`),
      ]);
  });
}

function toSdp(lines: Line[]): string {
  return [
    "v=0",
    `a=group:BUNDLE ${lines.map((line) => line.mid).join(" ")}`,
    ...lines.flatMap((line) => {
      const payloads = listed(line);
      return [
        `m=${line.kind} 9 UDP/TLS/RTP/SAVPF ${payloads.map((p) => p.pt).join(" ")}`,
        `a=mid:${line.mid}`,
        `a=${line.by ? "sendonly" : "recvonly"}`,
        ...payloads.flatMap((p) => [
          `a=rtpmap:${p.pt} ${p.map}`,
          ...(p.fmtp ? [`a=fmtp:${p.pt} ${p.fmtp}`] : []),
        ]),
      ];
    }),
    "",
  ].join("\r\n");
}

function connect(lines: Line[]) {
  const made: RTCSessionDescriptionInit[] = [];
  const peerConnection = {
    createOffer: vi.fn(async () => {
      const offer = { type: "offer" as const, sdp: toSdp(lines) };
      made.push(offer);
      return offer;
    }),
    getTransceivers: () => lines.flatMap((line) => line.by ?? []),
  } as unknown as RTCPeerConnection;
  installDistinctSendPayloadTypes(peerConnection);
  return { made, offer: () => peerConnection.createOffer() };
}

const names = (transceiver: FakeTransceiver) =>
  transceiver.preferences?.map((preferred) =>
    preferred.mimeType
      .split("/")[1]
      ?.concat(
        preferred.mimeType === "video/H264"
          ? `/${mode(preferred.sdpFmtpLine) ? 1 : 0}`
          : "",
      ),
  );

describe("installDistinctSendPayloadTypes", () => {
  beforeEach(() => {
    stubCapabilities();
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("offers a new camera again without the codecs a received video numbers differently", async () => {
    const mic = fakeTransceiver("audio", "0");
    const camera = fakeTransceiver("video", null);
    const lines: Line[] = [
      { mid: "0", kind: "audio", codecs: [OPUS], by: mic },
      { mid: "1", kind: "audio", codecs: [OPUS] },
      { mid: "2", kind: "video", codecs: RECEIVED_VIDEO },
      { mid: "3", kind: "video", codecs: FIREFOX_VIDEO, by: camera },
    ];
    expect(clashingSendCodecs(toSdp(lines))).toEqual(
      new Map([["3", { kind: "video", choices: new Set(["vp9", "av1"]) }]]),
    );

    const { made, offer } = connect(lines);
    const result = await offer();

    expect(made).toHaveLength(2);
    expect(result).toBe(made[1]);
    expect(clashingSendCodecs(result.sdp ?? "").size).toBe(0);
    expect(names(camera)).toEqual(["VP8", "H264/1", "H264/0", "rtx"]);
    expect(mic.setCodecPreferences).not.toHaveBeenCalled();

    // The next offer has nothing left to change.
    await offer();
    expect(made).toHaveLength(3);
    expect(camera.setCodecPreferences).toHaveBeenCalledTimes(1);
  });

  it("returns the first offer itself when no number has two meanings", async () => {
    // Chromium: a send section reuses the numbers of a received one.
    const shared = [...video(96, "VP8", 97), ...video(102, "H264", 103)];
    const camera = fakeTransceiver("video", null);
    const { made, offer } = connect([
      { mid: "0", kind: "video", codecs: shared },
      { mid: "1", kind: "video", codecs: shared, by: camera },
    ]);

    const result = await offer();

    expect(result).toBe(made[0]);
    expect(made).toHaveLength(1);
    expect(camera.setCodecPreferences).not.toHaveBeenCalled();
  });

  it("leaves a running camera alone when a video received later agrees with it", async () => {
    const camera = fakeTransceiver("video", "0");
    const { made, offer } = connect([
      { mid: "0", kind: "video", codecs: FIREFOX_VIDEO, by: camera },
      { mid: "1", kind: "video", codecs: [...VP8, ...H264] },
    ]);

    expect(await offer()).toBe(made[0]);
    expect(camera.setCodecPreferences).not.toHaveBeenCalled();
  });

  it("moves a running camera off its codec when that codec itself clashes", async () => {
    // Made up: not seen in a real call.
    const camera = fakeTransceiver("video", "0");
    const { offer } = connect([
      { mid: "0", kind: "video", codecs: FIREFOX_VIDEO, by: camera },
      { mid: "1", kind: "video", codecs: video(120, "H264", 124, h264(1)) },
    ]);

    const result = await offer();

    expect(names(camera)).toEqual(["VP9", "H264/1", "H264/0", "AV1", "rtx"]);
    expect(clashingSendCodecs(result.sdp ?? "").size).toBe(0);
  });

  it("keeps a running codec first when other codecs of its section clash", async () => {
    const camera = fakeTransceiver("video", "0");
    const screen = fakeTransceiver("video", "2");
    const { offer } = connect([
      { mid: "0", kind: "video", codecs: FIREFOX_VIDEO, by: camera },
      { mid: "1", kind: "video", codecs: RECEIVED_VIDEO },
      { mid: "2", kind: "video", codecs: VP8, by: screen },
    ]);

    await offer();

    expect(names(camera)).toEqual(["VP8", "H264/1", "H264/0", "rtx"]);
    expect(screen.setCodecPreferences).not.toHaveBeenCalled();
  });

  it("takes out only the clashing H264 profile of a running H264 camera", async () => {
    const camera = fakeTransceiver("video", "0");
    const { offer } = connect([
      {
        mid: "0",
        kind: "video",
        codecs: [...H264, ...H264_MODE0, ...VP8],
        by: camera,
      },
      { mid: "1", kind: "video", codecs: video(97, "VP9", 98) },
    ]);

    await offer();

    expect(names(camera)?.slice(0, 2)).toEqual(["H264/1", "VP8"]);
    expect(names(camera)).not.toContain("H264/0");
  });

  it("limits new share audio and leaves the running microphone alone", async () => {
    const mic = fakeTransceiver("audio", "0");
    const share = fakeTransceiver("audio", null);
    const { offer } = connect([
      { mid: "0", kind: "audio", codecs: [OPUS], by: mic },
      { mid: "1", kind: "audio", codecs: [{ ...OPUS, pt: 101 }] },
      { mid: "2", kind: "audio", codecs: [OPUS, TELEPHONE], by: share },
    ]);

    await offer();

    expect(names(share)).toEqual(["opus"]);
    expect(mic.setCodecPreferences).not.toHaveBeenCalled();
  });

  it("leaves the offer as it is and warns once when no codec would be left", async () => {
    stubCapabilities({
      ...CAPABILITIES,
      video: [codec("video/VP8"), codec("video/rtx")],
    });
    const camera = fakeTransceiver("video", null);
    const { made, offer } = connect([
      { mid: "0", kind: "video", codecs: video(124, "H264", 99, h264(1)) },
      { mid: "1", kind: "video", codecs: VP8, by: camera },
    ]);

    expect(await offer()).toBe(made[0]);
    expect(await offer()).toBe(made[1]);
    expect(camera.setCodecPreferences).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("stops after three rounds and warns once", async () => {
    // Each re-offer puts the next codec's rtx on the taken number.
    const rtxOn125 = (pt: number, map: string) => video(pt, map, 125);
    const camera = fakeTransceiver("video", null);
    const lines: Line[] = [
      { mid: "0", kind: "video", codecs: RECEIVED_VIDEO },
      { mid: "1", kind: "video", codecs: rtxOn125(121, "VP9"), by: camera },
    ];
    const next = [rtxOn125(99, "AV1"), rtxOn125(120, "VP8"), rtxOn125(96, "X")];
    camera.setCodecPreferences.mockImplementation(() => {
      lines[1] = { ...(lines[1] as Line), codecs: next.shift() ?? [] };
    });
    stubCapabilities({
      ...CAPABILITIES,
      video: ["VP9", "AV1", "VP8", "X", "rtx"].map((n) => codec(`video/${n}`)),
    });
    const { made, offer } = connect(lines);

    await offer();

    expect(made).toHaveLength(4);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("changes nothing where codec preferences cannot be set", async () => {
    // Firefox ESR 115: neither method exists.
    vi.stubGlobal("RTCRtpSender", {});
    vi.stubGlobal("RTCRtpReceiver", {});
    const camera = fakeTransceiver("video", null);
    Reflect.deleteProperty(camera, "setCodecPreferences");
    const { made, offer } = connect([
      { mid: "0", kind: "video", codecs: RECEIVED_VIDEO },
      { mid: "1", kind: "video", codecs: FIREFOX_VIDEO, by: camera },
    ]);

    expect(await offer()).toBe(made[0]);
    expect(made).toHaveLength(1);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });
});

describe("clashingSendCodecs", () => {
  it("ignores sections we do not send and sections outside the bundle", () => {
    const received = toSdp([
      { mid: "0", kind: "video", codecs: RECEIVED_VIDEO },
      { mid: "1", kind: "video", codecs: FIREFOX_VIDEO },
    ]);
    expect(clashingSendCodecs(received).size).toBe(0);

    const unbundled = toSdp([
      { mid: "0", kind: "video", codecs: RECEIVED_VIDEO },
      {
        mid: "1",
        kind: "video",
        codecs: FIREFOX_VIDEO,
        by: fakeTransceiver("video", null),
      },
    ]).replace("BUNDLE 0 1", "BUNDLE 1");
    expect(clashingSendCodecs(unbundled).size).toBe(0);
  });
});

/** The private factory SFUClient uses when none is injected. */
interface TransportOwner {
  createPartyTracksTransport: NonNullable<
    SFUClientOptions["createPartyTracksTransport"]
  >;
}

describe("SFUClient's own media transport", () => {
  it("installs the codec check and the Opus packet time on its connection", async () => {
    const applied: RTCSessionDescriptionInit[] = [];
    const createOffer = async () => ({ type: "offer", sdp: "" });
    const peerConnection = {
      createOffer,
      setRemoteDescription: async (description: RTCSessionDescriptionInit) => {
        applied.push(description);
      },
    } as unknown as RTCPeerConnection;
    const client = new SFUClient("room") as unknown as TransportOwner;
    const transport = client.createPartyTracksTransport({
      roomSlug: "room",
      participantId: "participant",
      voiceToken: "token",
    });

    media.connect(peerConnection);
    await peerConnection.setRemoteDescription({
      type: "answer",
      sdp: "m=audio 9 RTP/AVP 109\r\na=rtpmap:109 opus/48000/2\r\n",
    });

    expect(peerConnection.createOffer).not.toBe(createOffer);
    expect(applied[0]?.sdp).toContain("a=ptime:10");
    transport.dispose();
  });
});
