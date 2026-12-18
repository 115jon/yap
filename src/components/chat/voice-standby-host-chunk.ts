import { loadChunk } from "@/lib/load-chunk";

/**
 * The standby host's chunk (the voice client the warm session runs on). The
 * shell's lazy host and the sidebar's join intent share this one import, so
 * pointing at a voice channel starts the download while React is still
 * rendering the host, not after it.
 */
export function loadVoiceStandbyHost() {
  return loadChunk(() => import("./VoiceStandbyHost"));
}
