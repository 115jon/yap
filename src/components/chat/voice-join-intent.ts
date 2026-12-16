import { noteStandbyInteraction } from "@/lib/voice/standby-gate";
import { isStandbyWarm } from "@/lib/voice/standby-registry";
import { prefetchVoiceChannelJoin } from "@/lib/voice/voice-admission-client";
import { prewarmWebRtc } from "@/lib/voice/webrtc-prewarm";
import { loadVoiceChannelView } from "./voice-channel-view-chunk";

/**
 * Pointing at a voice channel is the best early sign of a join. Start the
 * voice stage's download, so a click renders at once and claims the warm
 * session. A channel with a warm standby needs no tickets of its own: the
 * session already holds them, and fetching more would only spend the ticket
 * route's rate limit.
 */
export function startVoiceJoinIntent(target: {
  serverId: string;
  channelId: string;
}): void {
  // Hover and focus count as use of the page, so an untouched tab's
  // standby comes back (still on an idle moment) for the channel in reach.
  noteStandbyInteraction();
  void loadVoiceChannelView();
  if (isStandbyWarm(target.channelId, target.serverId)) return;
  prewarmWebRtc();
  prefetchVoiceChannelJoin(target);
}
