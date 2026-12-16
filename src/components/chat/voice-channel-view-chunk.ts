/**
 * The voice stage's chunk. The shell's lazy view and the sidebar's join
 * intent share this one import, so pointing at a voice channel starts the
 * download the click will need and the view never loads twice.
 */
export function loadVoiceChannelView() {
  return import("@/components/chat/VoiceChannelView");
}
