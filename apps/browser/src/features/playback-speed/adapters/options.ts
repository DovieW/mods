import {
  playbackRulesKey,
  playbackSettingsKey,
} from "../../../contracts/playback-speed";
import {
  editorProfile,
  readEditingProfile,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  ruleOrigins,
  maxSiteRules,
  normalizePattern,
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
export async function playbackOnSite(host: string, mode: "allow" | "exclude") {
  const edit = (await readEditingProfile())?.id;
  const { rules } = await readPlaybackSettings(edit);
  // An exclusion already wins over an allow rule. Keep its speed and lock intact.
  const exact = (rule: SiteRule) => rule.pattern === host && !rule.subdomains;
  const next = rules.filter(
    (rule) => mode !== "allow" || !exact(rule) || rule.mode !== "exclude",
  );
  const match = next.find((rule) => exact(rule) && rule.mode === mode);
  if (match) delete match.disabled;
  else next.push({ pattern: host, subdomains: false, mode });
  if (next.length > maxSiteRules || normalizePattern(host) !== host)
    throw Error("Check playback rules");
  await savePlaybackOptions(undefined, next, edit);
}
