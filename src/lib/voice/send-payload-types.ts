// Firefox can give one payload type two meanings in a BUNDLE group: a section
// we receive keeps the far end's numbers, and a section we send has Firefox's
// own. The SFU refuses such an offer. An offer with a clash is made again with
// the clashing codecs left out of the sections that send them; one without is
// returned as it is.
// Firefox: https://bugzilla.mozilla.org/show_bug.cgi?id=2105353

type Kind = "audio" | "video";

interface Codec {
  /** What the payload type stands for in its section. */
  meaning: string;
  /** What to leave out to free it: this codec, or the one an rtx repairs. */
  choice: string;
}

interface Section {
  mid: string;
  kind: Kind;
  sends: boolean;
  /** By payload type, in the order of the m= line. */
  codecs: Map<string, Codec>;
}

export interface SendClash {
  kind: Kind;
  /** Codec names; H264 with its profile and packetization mode. */
  choices: Set<string>;
}

/** Entries that are no codec of their own: something else must be left. */
const HELPERS = new Set([
  "rtx",
  "red",
  "ulpfec",
  "flexfec-03",
  "telephone-event",
  "cn",
]);

const ROUNDS = 3;

/** H264 profiles are separate codecs to prefer: one can go and another stay. */
function choiceOf(name: string, fmtp = ""): string {
  if (name !== "h264") return name;
  const profile = /profile-level-id=([0-9a-f]+)/i.exec(fmtp)?.[1] ?? "";
  const mode = /packetization-mode=(\d)/.exec(fmtp)?.[1] ?? "0";
  return `h264 ${profile.toLowerCase()}/${mode}`;
}

const nameOf = (choice: string) => choice.split(" ")[0] ?? choice;

function parseBundled(sdp: string): Section[] {
  const parts: string[][] = [[]];
  for (const line of sdp.split(/\r?\n/)) {
    if (line.startsWith("m=")) parts.push([]);
    parts[parts.length - 1]?.push(line);
  }
  const [session = [], ...media] = parts;
  const bundled = new Set(
    session
      .find((line) => line.startsWith("a=group:BUNDLE "))
      ?.split(" ")
      .slice(1),
  );
  const sections: Section[] = [];
  for (const lines of media) {
    const head = lines[0]?.split(" ") ?? [];
    const kind = head[0]?.slice(2);
    const mid = lines.find((line) => line.startsWith("a=mid:"))?.slice(6);
    if ((kind !== "audio" && kind !== "video") || !mid || !bundled.has(mid)) {
      continue;
    }
    const maps = new Map<string, string>();
    const fmtps = new Map<string, string>();
    for (const line of lines) {
      const map = /^a=rtpmap:(\d+) (\S+)/.exec(line);
      if (map?.[1] && map[2]) maps.set(map[1], map[2].toLowerCase());
      const fmtp = /^a=fmtp:(\d+) (.*)/.exec(line);
      if (fmtp?.[1] && fmtp[2]) fmtps.set(fmtp[1], fmtp[2]);
    }
    const codecs = new Map<string, Codec>();
    for (const pt of head.slice(3)) {
      const map = maps.get(pt);
      if (!map) continue;
      // An rtx means "rtx of that codec"; no other fmtp changes a meaning.
      const apt = /(?:^|;)\s*apt=(\d+)/.exec(fmtps.get(pt) ?? "")?.[1] ?? "";
      const repaired = maps.get(apt)?.split("/")[0];
      codecs.set(pt, {
        meaning: repaired ? `${map} of ${repaired}` : map,
        choice: repaired
          ? choiceOf(repaired, fmtps.get(apt))
          : choiceOf(map.split("/")[0] ?? map, fmtps.get(pt)),
      });
    }
    sections.push({
      mid,
      kind,
      sends: lines.includes("a=sendonly") || lines.includes("a=sendrecv"),
      codecs,
    });
  }
  return sections;
}

/**
 * By mid, the send sections of an offer that use a payload type, for a codec or
 * its rtx, which another bundled section uses for something else.
 */
export function clashingSendCodecs(sdp: string): Map<string, SendClash> {
  const sections = parseBundled(sdp);
  const clashes = new Map<string, SendClash>();
  for (const send of sections) {
    if (!send.sends) continue;
    for (const [pt, codec] of send.codecs) {
      const taken = sections.some((other) => {
        const theirs = other.codecs.get(pt);
        return theirs !== undefined && theirs.meaning !== codec.meaning;
      });
      if (!taken) continue;
      const clash = clashes.get(send.mid) ?? {
        kind: send.kind,
        choices: new Set<string>(),
      };
      clash.choices.add(codec.choice);
      clashes.set(send.mid, clash);
    }
  }
  return clashes;
}

/**
 * What we may send less `banned` (names or choices), in the order the offer had
 * it. Null when no codec of its own would be left.
 */
function preferences(
  kind: Kind,
  banned: ReadonlySet<string>,
  order: readonly string[],
): RTCRtpCodec[] | null {
  const sendable = new Set(
    RTCRtpSender.getCapabilities?.(kind)?.codecs.map((codec) =>
      codec.mimeType.toLowerCase(),
    ),
  );
  const codecs = (RTCRtpReceiver.getCapabilities?.(kind)?.codecs ?? []).flatMap(
    (codec) => {
      if (!sendable.has(codec.mimeType.toLowerCase())) return [];
      const name = codec.mimeType.split("/")[1]?.toLowerCase() ?? "";
      return [{ codec, name, choice: choiceOf(name, codec.sdpFmtpLine) }];
    },
  );
  // A choice no capability matches (fmtp written another way) bans the name.
  const unmatched = new Set<string>();
  for (const choice of banned) {
    if (!codecs.some((entry) => entry.choice === choice)) {
      unmatched.add(nameOf(choice));
    }
  }
  // rtx and friends go last: they follow the codec they belong to.
  const rank = ({ name, choice }: { name: string; choice: string }) => {
    if (HELPERS.has(name)) return order.length;
    let at = order.indexOf(choice);
    if (at === -1) at = order.findIndex((other) => nameOf(other) === name);
    return at === -1 ? order.length : at;
  };
  const kept = codecs
    .filter(
      ({ name, choice }) =>
        !banned.has(name) && !banned.has(choice) && !unmatched.has(name),
    )
    .sort((a, b) => rank(a) - rank(b));
  return kept.some(({ name }) => !HELPERS.has(name))
    ? kept.map(({ codec }) => codec)
    : null;
}

/** Leaves clashing codecs out; false when there is nothing more to change. */
function limitSendCodecs(
  transceivers: RTCRtpTransceiver[],
  sdp: string,
  clashes: Map<string, SendClash>,
  limited: WeakMap<RTCRtpTransceiver, Set<string>>,
): boolean {
  const sections = parseBundled(sdp);
  const negotiated = new Set(
    transceivers.map((transceiver) => transceiver.mid),
  );
  let changed = false;
  for (const transceiver of transceivers) {
    const { mid, direction } = transceiver;
    if (
      (direction !== "sendonly" && direction !== "sendrecv") ||
      typeof transceiver.setCodecPreferences !== "function"
    ) {
      continue;
    }
    const kind = transceiver.receiver.track.kind as Kind;
    // A negotiated section answers for itself, so its codec stays unless that
    // codec clashes. A new one cannot be told from the other new ones.
    const own = sections.filter(
      (section) =>
        section.sends &&
        section.kind === kind &&
        (mid === null ? !negotiated.has(section.mid) : section.mid === mid),
    );
    const banned = new Set(limited.get(transceiver));
    const before = banned.size;
    for (const section of own) {
      for (const choice of clashes.get(section.mid)?.choices ?? []) {
        banned.add(mid === null ? nameOf(choice) : choice);
      }
    }
    if (banned.size === before) continue;
    const codecs = preferences(
      kind,
      banned,
      own.flatMap((section) =>
        [...section.codecs.values()].map((codec) => codec.choice),
      ),
    );
    if (!codecs) continue;
    try {
      transceiver.setCodecPreferences(codecs);
    } catch (error) {
      console.warn("[voice] setCodecPreferences failed", error);
      continue;
    }
    limited.set(transceiver, banned);
    changed = true;
    console.info("[voice] send codecs limited", {
      mid,
      kind,
      banned: [...banned],
    });
  }
  return changed;
}

const installed = new WeakSet<RTCPeerConnection>();

export function installDistinctSendPayloadTypes(
  peerConnection: RTCPeerConnection,
): void {
  if (
    installed.has(peerConnection) ||
    typeof peerConnection.createOffer !== "function"
  ) {
    return;
  }
  installed.add(peerConnection);
  const createOffer = peerConnection.createOffer.bind(peerConnection);
  const limited = new WeakMap<RTCRtpTransceiver, Set<string>>();
  let warned = false;

  peerConnection.createOffer = (async (options?: RTCOfferOptions) => {
    let offer = await createOffer(options);
    for (let round = 0; round < ROUNDS; round++) {
      const sdp = offer.sdp ?? "";
      const clashes = clashingSendCodecs(sdp);
      if (
        clashes.size === 0 ||
        !limitSendCodecs(
          peerConnection.getTransceivers(),
          sdp,
          clashes,
          limited,
        )
      ) {
        break;
      }
      offer = await createOffer(options);
    }
    if (!warned) {
      const left = clashingSendCodecs(offer.sdp ?? "");
      if (left.size > 0) {
        warned = true;
        console.warn("[voice] offer keeps a payload type clash", {
          mids: [...left.keys()],
        });
      }
    }
    return offer;
  }) as RTCPeerConnection["createOffer"];
}
