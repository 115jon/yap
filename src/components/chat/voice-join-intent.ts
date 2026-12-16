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
  void loadVoiceChannelView();
  if (isStandbyWarm(target.channelId, target.serverId)) return;
  prewarmWebRtc();
  prefetchVoiceChannelJoin(target);
}
