import { SettingsSwitch } from "@/components/chat/SettingsSwitch";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { describeApiError } from "@/lib/api-errors";
import { playNotification } from "@/lib/sounds";
import { setVoiceJoinNotify } from "@/lib/voice-join-setting-sync";
import {
  useSoundSettingsStore,
  type SoundSettings,
} from "@/stores/useSoundSettingsStore";
import { useUser } from "@kova/react";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/shallow";
import { CustomSoundsCard } from "./CustomSoundsCard";
import {
  RangeControl,
  RowError,
  SettingsCard,
  SettingsRow,
} from "./primitives";

type SoundToggleKey = keyof Pick<
  SoundSettings,
  | "notifications"
  | "voiceJoinLeave"
  | "selfConnectDisconnect"
  | "muteDeafen"
  | "screenShare"
  | "streamWatcherActivity"
>;

const SOUND_TOGGLES: Array<{ rowId: string; key: SoundToggleKey }> = [
  { rowId: "sound-notifications", key: "notifications" },
  { rowId: "sound-voice-join-leave", key: "voiceJoinLeave" },
  { rowId: "sound-connect", key: "selfConnectDisconnect" },
  { rowId: "sound-mute", key: "muteDeafen" },
  { rowId: "sound-screen-share", key: "screenShare" },
  { rowId: "sound-stream-viewers", key: "streamWatcherActivity" },
];

/** Sound settings for the signed-in user. Shared with the preview rail. */
export function useSoundSettingsForSettings() {
  const { user } = useUser();
  const settingsUserId = user?.id ?? null;
  const soundSettings = useSoundSettingsStore(
    useShallow((s) => s.getSettings(settingsUserId)),
  );
  const setSoundCurrentUser = useSoundSettingsStore((s) => s.setCurrentUser);

  useEffect(() => {
    if (settingsUserId) setSoundCurrentUser(settingsUserId);
  }, [settingsUserId, setSoundCurrentUser]);

  return { settingsUserId, soundSettings };
}

export default function NotificationsPanel() {
  const { settingsUserId, soundSettings } = useSoundSettingsForSettings();
  const updateSoundSettings = useSoundSettingsStore((s) => s.updateSettings);
  const soundsOn = soundSettings.soundsEnabled;
  const [joinsError, setJoinsError] = useState<string | null>(null);

  // The account keeps this one (the push reads it), so it saves, not just
  // flips; a refusal puts the switch back.
  const toggleVoiceChannelJoins = async () => {
    if (!settingsUserId) return;
    setJoinsError(null);
    try {
      await setVoiceJoinNotify(
        settingsUserId,
        !soundSettings.voiceChannelJoins,
      );
    } catch (error) {
      setJoinsError(describeApiError(error, "save your voice join setting"));
    }
  };

  return (
    <>
      <SettingsCard id="alerts">
        <SettingsRow
          id="voice-channel-joins"
          layout="inline"
          footer={joinsError ? <RowError>{joinsError}</RowError> : null}
        >
          {(ids) => (
            <SettingsSwitch
              checked={soundSettings.voiceChannelJoins}
              onChange={() => void toggleVoiceChannelJoins()}
              labelledBy={ids.labelId}
              describedBy={ids.descId}
              disabled={!settingsUserId}
            />
          )}
        </SettingsRow>
      </SettingsCard>

      <SettingsCard id="sounds">
        <SettingsRow id="sounds-enabled" layout="inline">
          {(ids) => (
            <SettingsSwitch
              checked={soundsOn}
              onChange={() =>
                updateSoundSettings(
                  { soundsEnabled: !soundsOn },
                  settingsUserId ?? undefined,
                )
              }
              labelledBy={ids.labelId}
              describedBy={ids.descId}
            />
          )}
        </SettingsRow>
        <SettingsRow id="sound-volume" layout="block" disabled={!soundsOn}>
          {(ids) => (
            <RangeControl
              ids={ids}
              value={soundSettings.soundVolume}
              disabled={!soundsOn}
              onChange={(value) =>
                updateSoundSettings(
                  { soundVolume: value },
                  settingsUserId ?? undefined,
                )
              }
            />
          )}
        </SettingsRow>
        {SOUND_TOGGLES.map(({ rowId, key }) => (
          <SettingsRow
            key={rowId}
            id={rowId}
            layout="inline"
            disabled={!soundsOn}
          >
            {(ids) => (
              <SettingsSwitch
                checked={soundSettings[key]}
                disabled={!soundsOn}
                onChange={() =>
                  updateSoundSettings(
                    { [key]: !soundSettings[key] },
                    settingsUserId ?? undefined,
                  )
                }
                labelledBy={ids.labelId}
                describedBy={ids.descId}
              />
            )}
          </SettingsRow>
        ))}
        <SettingsRow id="test-sound" layout="inline">
          {() => (
            <Button
              type="button"
              variant="secondary"
              aria-label="Play test notification sound"
              onClick={() => playNotification({ bypassToggles: true })}
            >
              <Icon name="play" size="sm" />
              Play
            </Button>
          )}
        </SettingsRow>
      </SettingsCard>

      <CustomSoundsCard
        settingsUserId={settingsUserId}
        soundSettings={soundSettings}
      />
    </>
  );
}
