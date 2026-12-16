import { useOccupiedVoiceStandby } from "@/lib/voice/voice-standby";
import type { OccupiedVoiceStandbyInput } from "@/lib/voice/voice-standby-targets";

/**
 * Keeps the warm voice sessions of the active server's occupied channels
 * alive. Lazy: it brings the voice code in only once the launcher has a
 * reason to, and it lives on every route, so a channel opened from a text
 * route finds its session already warm.
 */
export default function VoiceStandbyHost({
  standby,
}: {
  standby: OccupiedVoiceStandbyInput;
}) {
  useOccupiedVoiceStandby(standby);
  return null;
}
