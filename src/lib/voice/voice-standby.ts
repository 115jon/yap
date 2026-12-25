import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  getAppSessionState,
  subscribeAppSessionState,
} from "@/lib/app-session-recovery";
import { clog } from "@/lib/console-logger";
import {
  createLocalMediaOwner,
  releaseLocalStream,
  type LocalMediaOwner,
} from "@/lib/local-media-manager";
import { SFUClient } from "@/lib/sfu-client";
import {
  clearStandbyRegistryForTests,
  registerEarlyPromote,
  registerServerStandbyDrop,
  setStandbyWarm,
  type EarlyPromoteRequest,
} from "@/lib/voice/standby-registry";
import {
  getStandbyIntent,
  isStandbyGateOpen,
  subscribeStandbyGate,
} from "@/lib/voice/standby-gate";
import {
  selectStandbyChannelIds,
  type OccupiedVoiceStandbyInput,
} from "@/lib/voice/voice-standby-targets";
import {
  createPublicationLiveness,
  type PublicationLiveness,
} from "@ralph/voice-media";
import { startStandbyKeepAlive } from "@/lib/voice/standby-keepalive";
import {
  createSilentAudioTrack,
  type SilentAudioTrack,
} from "@/lib/voice/standby-audio";

const standbyLog = clog("VoiceStandby");

export interface VoiceStandbyProfile {
  channelId: string;
  serverId: string;
  roomSlug: string;
  userId: string;
  name: string;
  username?: string;
  displayName?: string | null;
  avatarUrl?: string;
  avatarDisplay?: import("@/lib/avatar-display").AvatarDisplay | string | null;
}

export interface VoiceStandbySession {
  readonly sfu: SFUClient;
  /** Owns the microphone the join opens; standby itself never opens it. */
  readonly mediaOwner: LocalMediaOwner;
  silence: SilentAudioTrack | null;
  /** A click already promoted this session (the view only takes it over). */
  readonly earlyPromoted?: boolean;
}

interface StandbyRecord extends VoiceStandbySession {
  readonly key: string;
  readonly channelId: string;
  readonly serverId: string;
  /** The account the session was opened for. */
  readonly userId: string;
  holds: number;
  claimed: boolean;
  disposed: boolean;
  audible: boolean;
  /** Whether the paused silence's SFU track is still alive. */
  readonly liveness: PublicationLiveness;
  /** Ends the app-session watch that drops this session while unclaimed. */
  stopWatchingSession: (() => void) | null;
  /** Ends the keep-alive pulses of the idle silence (see standby-keepalive). */
  stopKeepAlive: (() => void) | null;
  /** Promoted by a click, before the view that will own it has mounted. */
  earlyPromoted: boolean;
  /** The view has taken an early promotion over. */
  adopted: boolean;
  /** Ends the wait for that view (set while it is still to come). */
  stopWaitingForView: (() => void) | null;
}

const sessions = new Map<string, StandbyRecord>();
const liveClaims = new Map<string, StandbyRecord>();
const joining = new Set<string>();

/**
 * `localStorage["ralph:voice-standby"] = "off"` turns standby off for this
 * browser: a troubleshooting switch, and how `pnpm bench:voice` measures a
 * cold join into an occupied channel.
 */
export const VOICE_STANDBY_STORAGE_KEY = "ralph:voice-standby";

export function isVoiceStandbyDisabled(): boolean {
  try {
    return (
      globalThis.localStorage?.getItem(VOICE_STANDBY_STORAGE_KEY) === "off"
    );
  } catch {
    return false;
  }
}

function sessionKey(channelId: string, serverId: string): string {
  return `${serverId}:${channelId}`;
}

function stopStandbyCapture(record: StandbyRecord): void {
  releaseLocalStream(record.mediaOwner);
  record.silence?.stop();
  record.silence = null;
}

function stopKeepAlive(record: StandbyRecord): void {
  record.stopKeepAlive?.();
  record.stopKeepAlive = null;
}

function dispose(record: StandbyRecord): void {
  if (record.disposed) return;
  record.disposed = true;
  stopKeepAlive(record);
  record.stopWatchingSession?.();
  record.stopWatchingSession = null;
  sessions.delete(record.key);
  liveClaims.delete(record.key);
  setStandbyWarm(record.channelId, record.serverId, false);
  record.sfu.disconnect("component-unmount");
  if (!record.claimed) stopStandbyCapture(record);
}

function createRecord(profile: VoiceStandbyProfile): StandbyRecord {
  let silence: SilentAudioTrack | null = null;
  try {
    silence = createSilentAudioTrack();
  } catch (error) {
    standbyLog.warn("Standby audio unavailable", error);
  }
  return {
    key: sessionKey(profile.channelId, profile.serverId),
    channelId: profile.channelId,
    serverId: profile.serverId,
    userId: profile.userId,
    sfu: new SFUClient(profile.roomSlug),
    mediaOwner: createLocalMediaOwner(),
    silence,
    holds: 0,
    claimed: false,
    disposed: false,
    audible: false,
    liveness: createPublicationLiveness(),
    stopWatchingSession: null,
    stopKeepAlive: null,
    earlyPromoted: false,
    adopted: false,
    stopWaitingForView: null,
  };
}

/**
 * Warms a standby session without touching the microphone: the room socket
 * connects hidden (`standby: true`), the SFU session is created, ICE/DTLS
 * come up and a silent track is pushed, so a join only has to swap the
 * microphone in. The voice socket stays unidentified (see
 * `SFUClient.connectVoice`), so the room is never offered this session's
 * track and this session pulls nobody's audio before the user joins. The
 * microphone is first opened by the join itself.
 */
async function warm(
  record: StandbyRecord,
  profile: VoiceStandbyProfile,
): Promise<void> {
  // A prepared session that cannot connect is not kept: the join makes its
  // own. A claimed one belongs to the call, which shows its own state.
  record.sfu.on("audio-recovery", ({ stage }) => {
    if (stage === "gave-up" && !record.claimed) dispose(record);
  });
  record.sfu.connect(
    profile.name,
    profile.avatarUrl,
    profile.userId,
    profile.username,
    profile.displayName,
    profile.avatarDisplay,
    {
      channelId: profile.channelId,
      serverId: profile.serverId,
      standby: true,
    },
  );
  // Warm (so a join intent skips fetching tickets of its own) only once the
  // session is negotiated; one that never gets there must not claim to be.
  if (!record.silence) return;
  const published = await record.sfu
    .publishTracksIf(record.silence.stream, "cam", () => !record.disposed)
    .catch((error) => {
      standbyLog.warn("Standby publish failed", error);
      return false;
    });
  if (published && !record.disposed) {
    setStandbyWarm(record.channelId, record.serverId, true);
  } else if (!record.disposed) {
    setStandbyWarm(record.channelId, record.serverId, false);
  }
  if (!published || record.disposed) {
    if (!record.claimed) {
      record.silence?.stop();
      record.silence = null;
    }
    return;
  }
  // Negotiated: idle until a join claims it (no audio thread, no RTP). The
  // SFU drops a track without media after 30 s; a later claim republishes.
  if (!record.claimed && record.silence) {
    record.silence.pause();
    record.liveness.markIdle();
    // Short pulses of silence keep the track alive while it waits.
    record.stopKeepAlive = startStandbyKeepAlive({
      liveness: record.liveness,
      silence: () => record.silence,
      isHeld: () => !record.claimed && !record.disposed,
    });
  }
}

/**
 * An app session that stops being active drops this standby at once, while
 * unclaimed. One watch per session, not a module-wide flag, so nothing
 * outlives (or is outlived by) the session it guards.
 */
function watchAppSession(record: StandbyRecord): void {
  record.stopWatchingSession = subscribeAppSessionState(() => {
    if (getAppSessionState() !== "active" && !record.claimed) dispose(record);
  });
}

export function holdVoiceStandby(profile: VoiceStandbyProfile): {
  session: VoiceStandbySession | null;
  release: () => void;
} {
  const key = sessionKey(profile.channelId, profile.serverId);
  const none = { session: null, release: () => undefined };
  if (
    joining.has(key) ||
    isVoiceStandbyDisabled() ||
    getAppSessionState() !== "active"
  ) {
    return none;
  }
  const claimed = liveClaims.get(key);
  if (claimed && !claimed.disposed) {
    // Another account's join is never handed to this one.
    if (claimed.userId !== profile.userId) return none;
    return { session: claimed, release: () => undefined };
  }

  let record = sessions.get(key);
  // A warm session carries its account's identity: one opened for another
  // account is dropped, never shared.
  if (record && !record.disposed && record.userId !== profile.userId) {
    dispose(record);
  }
  if (!record || record.disposed) {
    record = createRecord(profile);
    sessions.set(key, record);
    watchAppSession(record);
    void warm(record, profile);
  }
  record.holds += 1;
  let released = false;
  const held = record;
  return {
    session: held,
    release: () => {
      if (released) return;
      released = true;
      held.holds -= 1;
      if (held.holds <= 0 && !held.claimed) dispose(held);
    },
  };
}

export function markVoiceChannelJoining(
  channelId: string,
  serverId: string,
): void {
  joining.add(sessionKey(channelId, serverId));
}

export function claimVoiceStandby(
  channelId: string,
  serverId: string,
  userId: string,
  audible: boolean,
): VoiceStandbySession | null {
  const key = sessionKey(channelId, serverId);
  // A click already promoted this session: the view takes it over as it is,
  // so there is one promote and one join for the room to see.
  const promoting = liveClaims.get(key);
  if (promoting?.earlyPromoted && !promoting.adopted && !promoting.disposed) {
    if (promoting.userId !== userId) return null;
    promoting.adopted = true;
    promoting.stopWaitingForView?.();
    promoting.stopWaitingForView = null;
    applyClaimedAudible(promoting, audible);
    return promoting;
  }
  const record = sessions.get(key);
  if (!record || record.disposed) return null;
  // A session opened for another account is never this one's to join with.
  if (record.userId !== userId) return null;
  joining.add(key);
  record.claimed = true;
  // From here the call owns the silence: no pulse may touch it again.
  stopKeepAlive(record);
  record.stopWatchingSession?.();
  record.stopWatchingSession = null;
  // Silence flows again at once, so the SFU has packets for this track by
  // the time the room is told about it and others pull it.
  void record.silence?.resume();
  republishIfStale(record);
  sessions.delete(key);
  liveClaims.set(key, record);
  applyClaimedAudible(record, audible);
  return record;
}

/**
 * How long a click's promotion waits for its view before it is given up.
 * Only a backstop: a navigation that goes elsewhere or a click on another
 * row already ends it (see `cancelUnadoptedVoicePromote`). It is long enough
 * for a slow view load (the lazy chunks on a slow connection). The view
 * claims the session before it asks for the microphone, so a permission
 * prompt never counts against it.
 */
export const EARLY_PROMOTE_VIEW_WAIT_MS = 15_000;

/**
 * A completed click on a voice row with a warm standby: claim it and send
 * the promote at once (see `SFUClient.promoteStandbyEarly`), instead of after
 * the route and the view have rendered. The view's `claimVoiceStandby` then
 * takes the session over and `adoptEarlyPromotion` hands it the events held
 * meanwhile. If no view takes it in time, it leaves as a join does when its
 * view goes away.
 */
export function promoteVoiceStandbyOnActivation(
  request: EarlyPromoteRequest,
): boolean {
  const { channelId, serverId, userId, selfMute, selfDeaf } = request;
  const key = sessionKey(channelId, serverId);
  const record = sessions.get(key);
  if (
    !record ||
    record.disposed ||
    record.userId !== userId ||
    joining.has(key) ||
    liveClaims.has(key) ||
    !record.sfu.canPromoteEarly()
  ) {
    return false;
  }
  const claimed = claimVoiceStandby(channelId, serverId, userId, !selfMute);
  if (claimed !== record) return false;
  record.sfu.promoteStandbyEarly({ selfMute, selfDeaf });
  record.earlyPromoted = true;
  const timer = setTimeout(
    () => abandonEarlyPromote(record),
    EARLY_PROMOTE_VIEW_WAIT_MS,
  );
  record.stopWaitingForView = () => clearTimeout(timer);
  return true;
}

/** The click's view never came for this session: leave as a join would. */
function abandonEarlyPromote(record: StandbyRecord): void {
  record.stopWaitingForView?.();
  record.stopWaitingForView = null;
  if (record.disposed || !record.earlyPromoted) return;
  record.earlyPromoted = false;
  const key = record.key;
  if (liveClaims.get(key) === record) liveClaims.delete(key);
  joining.delete(key);
  setStandbyWarm(record.channelId, record.serverId, false);
  record.disposed = true;
  stopKeepAlive(record);
  record.audible = false;
  record.sfu.disconnect("component-unmount");
  stopStandbyCapture(record);
}

/** Another row was activated: a promotion still waiting for its view ends. */
export function cancelUnadoptedVoicePromote(except?: {
  channelId: string;
  serverId: string;
}): void {
  const exceptKey = except && sessionKey(except.channelId, except.serverId);
  for (const [key, record] of [...liveClaims]) {
    if (key === exceptKey) continue;
    if (record.earlyPromoted && record.stopWaitingForView) {
      abandonEarlyPromote(record);
    }
  }
}

registerEarlyPromote(
  promoteVoiceStandbyOnActivation,
  cancelUnadoptedVoicePromote,
);

/**
 * Drops what is held or still waiting for its view in a server this account
 * lost. A claimed call is not touched: its view ends it.
 */
function dropVoiceStandbysOn(serverId: string): void {
  for (const record of [...liveClaims.values()]) {
    if (record.serverId === serverId && record.stopWaitingForView) {
      abandonEarlyPromote(record);
    }
  }
  for (const record of [...sessions.values()]) {
    if (record.serverId === serverId) dispose(record);
  }
}

registerServerStandbyDrop(dropVoiceStandbysOn);

export function setClaimedVoiceAudible(
  channelId: string,
  serverId: string,
  audible: boolean,
): boolean {
  const record = liveClaims.get(sessionKey(channelId, serverId));
  if (!record || record.disposed) return false;
  applyClaimedAudible(record, audible);
  return true;
}

/**
 * A standby idle for longer than the SFU keeps a track without media has
 * lost its publication: resuming the silence (and swapping the microphone
 * in) would feed a track nobody can pull. Push it again before the room is
 * told about it; the join's microphone then replaces the silence on the new
 * publication as usual.
 */
function republishIfStale(record: StandbyRecord): void {
  const idleMs = record.liveness.idleMs();
  const stale = record.liveness.isStale();
  record.liveness.markFlowing();
  if (!stale) return;
  const trackName = record.sfu.getMicrophoneTrackName();
  const republished = !!trackName && record.sfu.republishTrack(trackName);
  standbyLog.info("Republished idle standby track", {
    idleMs: Math.round(idleMs),
    republished,
  });
}

/**
 * Mute state for a claimed session. While the standby silence is still the
 * published microphone there is nothing to gate (the join's capture replaces
 * it, see useVoiceChannel); once a real microphone is published, muting
 * disables its sender.
 */
function applyClaimedAudible(record: StandbyRecord, audible: boolean): void {
  record.audible = audible;
  const trackName = record.sfu.getMicrophoneTrackName();
  if (!trackName) return;
  const published = record.sfu.getPublishedTrack(trackName);
  if (!published || published === record.silence?.track) return;
  record.sfu.setPublishedTrackEnabled(trackName, audible);
}

export function retireVoiceStandby(channelId: string, serverId: string): void {
  const key = sessionKey(channelId, serverId);
  joining.delete(key);
  const claimed = liveClaims.get(key);
  liveClaims.delete(key);
  setStandbyWarm(channelId, serverId, false);
  if (!claimed) return;
  claimed.disposed = true;
  claimed.audible = false;
  stopStandbyCapture(claimed);
}

export function dropVoiceStandby(channelId: string, serverId: string): void {
  const key = sessionKey(channelId, serverId);
  retireVoiceStandby(channelId, serverId);
  const warming = sessions.get(key);
  if (warming) dispose(warming);
}

export function resetVoiceStandbyForTests(): void {
  for (const record of sessions.values()) dispose(record);
  for (const record of liveClaims.values()) {
    record.stopWaitingForView?.();
    record.disposed = true;
    stopStandbyCapture(record);
  }
  sessions.clear();
  liveClaims.clear();
  joining.clear();
  clearStandbyRegistryForTests();
}

/**
 * Whether standby sessions should exist right now: see `standby-gate`. The
 * tab is visible, online and signed in, and was used in the last minute; a
 * hidden tab or an untouched one drops its sessions at once.
 */
export function useVoiceStandbyActive(): boolean {
  return useSyncExternalStore(
    subscribeStandbyGate,
    isStandbyGateOpen,
    () => false,
  );
}

/** The voice channel last pointed at (see `noteStandbyIntent`). */
function useStandbyIntent() {
  return useSyncExternalStore(
    subscribeStandbyGate,
    getStandbyIntent,
    () => null,
  );
}

export function useOccupiedVoiceStandby(
  input?: OccupiedVoiceStandbyInput,
): void {
  const userId = input?.user?.id ?? "";
  // Every host ranks with the same intent, so they hold one session.
  const intent = useStandbyIntent();
  const standbyIds = selectStandbyChannelIds(input, intent);
  const standbyKey = [...standbyIds].sort().join(",");
  const latestRef = useRef({ input, standbyIds });
  const holdsRef = useRef(new Map<string, () => void>());
  // Whose sessions the holds are: a standby carries its account's identity.
  const holdsOwnerRef = useRef("");
  const active = useVoiceStandbyActive();
  const targetKey = `${active ? "on" : "off"}|${input?.serverId ?? ""}|${userId}|${input?.joinedChannelId ?? ""}|${standbyKey}`;

  useEffect(() => {
    latestRef.current = { input, standbyIds };
  }, [input, standbyIds]);

  useEffect(() => {
    const holds = holdsRef.current;
    const current = latestRef.current.input;
    const profile = current?.user;
    const desired = new Set(latestRef.current.standbyIds);
    if (holdsOwnerRef.current !== (profile?.id ?? "")) {
      for (const release of holds.values()) release();
      holds.clear();
      holdsOwnerRef.current = profile?.id ?? "";
    }
    const releaseMissing = () => {
      for (const [channelId, release] of holds) {
        if (desired.has(channelId)) continue;
        release();
        holds.delete(channelId);
      }
    };
    if (
      !active ||
      !current?.serverId ||
      current.serverId === "@me" ||
      !profile?.id
    ) {
      desired.clear();
      releaseMissing();
      return;
    }
    releaseMissing();
    for (const channelId of desired) {
      if (holds.has(channelId)) continue;
      const held = holdVoiceStandby({
        channelId,
        serverId: current.serverId,
        roomSlug: `voice-${current.serverId}-${channelId}`,
        userId: profile.id,
        name: profile.display_name?.trim() || profile.username || "Guest",
        username: profile.username,
        displayName: profile.display_name?.trim() || null,
        avatarUrl: profile.avatar_url ?? undefined,
        avatarDisplay: profile.avatar_display,
      });
      if (!held.session) continue;
      holds.set(channelId, held.release);
    }
  }, [targetKey, active]);

  useEffect(() => {
    const holds = holdsRef.current;
    return () => {
      for (const release of holds.values()) release();
      holds.clear();
    };
  }, []);
}
