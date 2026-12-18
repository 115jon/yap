import { isStandbyGateOpen, noteStandbyIntent } from "@/lib/voice/standby-gate";
import { isStandbyWarm } from "@/lib/voice/standby-registry";
import { prefetchVoiceChannelJoin } from "@/lib/voice/voice-admission-client";
import { prewarmWebRtc } from "@/lib/voice/webrtc-prewarm";
import { ignoreChunkLoadError } from "@/lib/load-chunk";
import { loadVoiceChannelView } from "./voice-channel-view-chunk";
import { loadVoiceStandbyHost } from "./voice-standby-host-chunk";

/**
 * Pointing at a voice channel is the best early sign of a join. Start the
 * voice stage's download, so a click renders at once and claims the warm
 * session. A channel with a warm standby needs no tickets of its own: the
 * session already holds them, and fetching more would only spend the ticket
 * route's rate limit.
 */
export function startVoiceJoinIntent(target: {
  userId: string;
  serverId: string;
  channelId: string;
}): void {
  const { userId, serverId, channelId } = target;
  // Hover, focus and press count as use of the page, and name the channel:
  // an occupied one is warmed (or its warm session kept) at once.
  noteStandbyIntent({ userId, serverId, channelId });
  void loadVoiceChannelView().catch(ignoreChunkLoadError);
  // The warm session is about to be opened (the gate is open): fetch the
  // host that opens it now, alongside the render that mounts it.
  if (isStandbyGateOpen())
    void loadVoiceStandbyHost().catch(ignoreChunkLoadError);
  if (isStandbyWarm(channelId, serverId)) return;
  prewarmWebRtc();
  prefetchVoiceChannelJoin({ serverId, channelId });
}
