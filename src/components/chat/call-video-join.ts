import { useCallStore } from "@/stores/useCallStore";

interface CallVideoJoin {
  cancel: () => void;
}

let pending: CallVideoJoin | undefined;

export function requestCallVideoJoin(
  channelId: string,
): CallVideoJoin | undefined {
  const call = useCallStore.getState();
  if (
    call.channelId !== channelId ||
    !call.voiceRoomId ||
    call.status === "idle"
  ) {
    return;
  }

  pending?.cancel();
  let joining = call.hasJoinedSFU;
  let startedAt = call.startedAt;
  const intent: CallVideoJoin = {
    cancel() {
      unsubscribe();
      if (pending === intent) pending = undefined;
    },
  };
  const unsubscribe = useCallStore.subscribe((next) => {
    if (
      next.status === "idle" ||
      next.callId !== call.callId ||
      next.channelId !== call.channelId ||
      next.voiceRoomId !== call.voiceRoomId ||
      (joining && (!next.hasJoinedSFU || next.startedAt !== startedAt))
    ) {
      intent.cancel();
    } else {
      joining ||= next.hasJoinedSFU;
      startedAt = next.startedAt;
    }
  });
  pending = intent;
  return intent;
}

export function getCallVideoJoin(): CallVideoJoin | undefined {
  return pending;
}

export function consumeCallVideoJoin(
  intent: CallVideoJoin | undefined,
): boolean {
  if (!intent || pending !== intent) return false;
  intent.cancel();
  return true;
}
