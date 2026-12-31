import { useEffect, useState } from "react";
import { lazy } from "@/lib/recoverable-lazy";
import {
  dismissSoundInteraction,
  onSoundInteractionNeeded,
  resumeSoundContext,
} from "@/lib/sounds";
import { prewarmAudioContext } from "@/lib/voice/prewarm-audio-context";
import { useCallStore } from "@/stores/useCallStore";
import { VoiceSurface } from "./VoiceSurface";

const AudioInteractionModal = lazy(() =>
  import("@/components/voice/AudioInteractionModal").then((mod) => ({
    default: mod.AudioInteractionModal,
  })),
);

/**
 * "Turn on sound", while the browser waits for a click before it plays any.
 * It stays away while a call rings: as a modal it would hide the call from
 * the keyboard and screen readers, and answering is a click as well.
 */
export function SoundBlockedDialog() {
  const [blocked, setBlocked] = useState(false);
  const ringing = useCallStore((s) => s.status === "ringing_incoming");
  const open = blocked && !ringing;

  useEffect(() => {
    onSoundInteractionNeeded(setBlocked);
    return () => onSoundInteractionNeeded(null);
  }, []);

  return (
    <VoiceSurface open={open}>
      <AudioInteractionModal
        open={open}
        onInteract={() => {
          prewarmAudioContext();
          resumeSoundContext();
        }}
        onClose={dismissSoundInteraction}
      />
    </VoiceSurface>
  );
}
