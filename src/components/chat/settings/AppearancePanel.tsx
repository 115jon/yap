import { SettingsSwitch } from "@/components/chat/SettingsSwitch";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useAppearanceTheme } from "../useAppearanceTheme";
import {
  SettingsCard,
  SettingsRow,
  useSettings,
  ValueText,
} from "./primitives";
import { ThemePicker } from "./ThemePicker";

export default function AppearancePanel() {
  const { preferences, setThemeSyncEnabled } = useAppearanceTheme();
  const { openThemePreview } = useSettings();

  return (
    <>
      <SettingsCard id="theme">
        <SettingsRow id="theme" layout="block" hideLabel>
          {() => <ThemePicker />}
        </SettingsRow>
        <SettingsRow id="theme-sync" layout="inline">
          {(ids) => (
            <SettingsSwitch
              checked={preferences.themeSyncEnabled}
              onChange={() =>
                void setThemeSyncEnabled(!preferences.themeSyncEnabled)
              }
              labelledBy={ids.labelId}
              describedBy={ids.descId}
            />
          )}
        </SettingsRow>
        <SettingsRow id="theme-preview" layout="inline">
          {(ids) => (
            <Button
              type="button"
              variant="secondary"
              aria-describedby={ids.descId}
              onClick={openThemePreview}
            >
              <Icon name="eye" size="sm" />
              Preview
            </Button>
          )}
        </SettingsRow>
      </SettingsCard>

      <SettingsCard id="motion">
        <SettingsRow id="reduced-motion" layout="inline">
          {() => <ValueText>Follows your device</ValueText>}
        </SettingsRow>
      </SettingsCard>
    </>
  );
}
