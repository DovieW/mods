import {
  playbackRulesKey,
  playbackSettingsKey,
} from "../../../contracts/playback-speed";
import { readSettings } from "../../../platform/storage/settings-profiles";
import {
  rulesFrom,
  settingsFrom,
  type PlaybackSettings,
  type SiteRule,
} from "../domain/settings";

export { playbackRuntimeKey as configKey } from "../../../contracts/playback-speed";
export const rememberedKey = "mods.playbackSpeed.lastRate";
export const tabUrlMessage = "mods.playbackSpeed.tabUrl";
export const topNavigatedMessage = "mods.playbackSpeed.topNavigated";
export const tabNavigatedMessage = "mods.playbackSpeed.tabNavigated";
export const playerSymbol = "browser-mods.playback-speed";

export type PlaybackConfig = {
  settings: PlaybackSettings;
  rules: SiteRule[];
  origins: string[];
};

export async function readPlaybackSettings(edit?: string) {
  const stored = await readSettings(
    "local",
    [playbackSettingsKey, playbackRulesKey],
    edit,
  );
  return {
    settings: settingsFrom(stored[playbackSettingsKey]),
    rules: rulesFrom(stored[playbackRulesKey]),
  };
}
