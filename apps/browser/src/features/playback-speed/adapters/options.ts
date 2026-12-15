import {
  playbackRulesKey,
  playbackSettingsKey,
} from "../../../contracts/playback-speed";
import {
  editorProfile,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  ruleOrigins,
  webOrigins,
  type PlaybackSettings,
  type SiteRule,
} from "../domain/settings";
import { readPlaybackSettings } from "./config";

export function loadPlaybackOptions() {
  return readPlaybackSettings(editorProfile());
}

export function savePlaybackOptions(
  settings?: PlaybackSettings,
  rules?: SiteRule[],
  edit?: string,
) {
  return writeSettings(
    "local",
    {
      ...(settings && { [playbackSettingsKey]: settings }),
      ...(rules && { [playbackRulesKey]: rules }),
    },
    edit,
  );
}

export function requestPlaybackAccess(rule?: SiteRule) {
  return chrome.permissions.request({
    origins: rule ? ruleOrigins(rule) : webOrigins,
  });
}

export async function playbackAccess(rule?: SiteRule) {
  return chrome.permissions.contains({
    origins: rule ? ruleOrigins(rule) : webOrigins,
  });
}

export async function playbackSiteRequirements() {
  const { settings, rules } = await readPlaybackSettings();
  if (!settings.enabled) return [];
  return settings.mode === "blacklist"
    ? [webOrigins]
    : rules
        .filter((rule) => !rule.disabled && rule.mode === "allow")
        .map(ruleOrigins);
}

export function watchPlaybackAccess(change: () => void) {
  chrome.permissions.onAdded.addListener(change);
  chrome.permissions.onRemoved.addListener(change);
  return () => {
    chrome.permissions.onAdded.removeListener(change);
    chrome.permissions.onRemoved.removeListener(change);
  };
}
