import { resumeSoundContext } from "@/lib/sounds";
import { callUserOfVoiceMember } from "@/lib/voice-presence";
import { prewarmAudioContext } from "@/lib/voice/prewarm-audio-context";
import { useChatStore } from "@/stores/chat-store";
import { useCallStore } from "@/stores/useCallStore";
import { sayIncomingCallFirst } from "./incoming-call-first";

/** The call that was clicked; what runs by then is read when it is joined. */
interface DmCallTarget {
  channelId: string;
  voiceRoomId: string;
  /** Shown while nobody else is in the call. */
  recipient: ReturnType<typeof useCallStore.getState>["remoteUser"];
}

export const REQUEST_JOIN_CALL_EVENT = "request-join-call";

export interface JoinCallRequest {
  channelId: string;
  name: string;
  join: () => void;
}

/** False when the page asks first; it then runs `join` on "Switch". */
export function mayJoinCallNow(detail: JoinCallRequest): boolean {
  return window.dispatchEvent(
    new CustomEvent(REQUEST_JOIN_CALL_EVENT, { detail, cancelable: true }),
  );
}

/** Answers the DM's ring or joins its running call; false if it did neither. */
export function joinDmCall({
  channelId,
  voiceRoomId,
  recipient,
}: DmCallTarget): boolean {
  const call = useCallStore.getState();
  const { gateway, user, voiceChannelStates } = useChatStore.getState();
  const here = call.channelId === channelId;
  const ringId = call.status === "ringing_incoming" ? call.callId : null;
  if (ringId && !here) {
    // Joining this call would take over another DM's ring.
    sayIncomingCallFirst();
    return false;
  }
  const members = voiceChannelStates[channelId] ?? [];
  if (!ringId && members.length === 0) return false;
  if (here && call.status === "active" && call.hasJoinedSFU) return false;

  prewarmAudioContext();
  resumeSoundContext();
  window.dispatchEvent(new CustomEvent("force-voice-disconnect"));
  if (ringId) {
    // The caller may be in the call already, but only an accept clears the
    // ring on the server and makes the call active for both.
    gateway?.sendCallAccept(ringId);
    return true;
  }
  // A ring of ours to someone else ends first, as for a new call.
  gateway?.leaveOwnRing();
  const store = useCallStore.getState();
  if (store.status !== "idle" && store.channelId === channelId) {
    store.joinSFU();
    return true;
  }
  const other = members.find((member) => member.user_id !== user?.id);
  store.joinRunningCall({
    remoteUser: other ? callUserOfVoiceMember(other) : recipient,
    channelId,
    voiceRoomId,
    joinedAt: Date.now(),
  });
  return true;
}
