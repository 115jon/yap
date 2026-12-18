import { promoteWarmStandbyOnActivation } from "@/lib/voice/standby-registry";
import { useVoiceSettingsStore } from "@/stores/useVoiceSettingsStore";

/**
 * A completed activation (click, tap, Enter, Space) of a channel row that
 * is about to open the voice stage and join it: promote that channel's warm
 * standby now, before the route and the view have rendered. The caller has
 * already ruled out a switch from a live session (its path asks first), and
 * the conditions here are the ones under which `handleSelectChannel` turns
 * the selection into an auto-join; anything else takes today's path.
 */
export function promoteVoiceRowOnActivation(input: {
  channel: { id: string; server_id?: string; channel_type: string } | undefined;
  userId: string | undefined;
  callActive: boolean;
  activeChannelId: string | null | undefined;
  forceVoiceJoin?: boolean;
}): boolean {
  const { channel, userId, callActive, activeChannelId } = input;
  if (
    !channel?.server_id ||
    channel.channel_type !== "voice" ||
    !userId ||
    callActive
  ) {
    return false;
  }
  // Selecting the stage that is already open joins only when asked to.
  if (channel.id === activeChannelId && !input.forceVoiceJoin) return false;
  const settings = useVoiceSettingsStore.getState().getSettings(userId);
  return promoteWarmStandbyOnActivation({
    channelId: channel.id,
    serverId: channel.server_id,
    userId,
    selfMute: settings.isMuted,
    selfDeaf: settings.isDeafened,
  });
}
