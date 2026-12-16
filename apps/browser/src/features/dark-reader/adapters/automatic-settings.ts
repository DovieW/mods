import { historySites, learnedKey, notifiedKey } from "../domain/learned";
import { repairKey, repairCss } from "../domain/repairs";
import { preferences, resolveTheme, type Preferences } from "../domain/theme";
import {
  editorProfile,
  readSettings,
  settingChanges,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { isOptionsSender } from "../../../platform/chrome/options-sender";

export const forcedKey = "mods.autoDark.forced";
export async function forcedSites(edit = editorProfile()) {
  return readExcludedSites(
    (await readSettings("local", forcedKey, edit))[forcedKey],
  );
}
export const autoDarkKey = "mods.autoDark.enabled";
export const autoDarkExcludedKey = "mods.autoDark.excluded";
export const autoDarkPermissionKey = "mods.autoDark.permissionRevision";
const autoDarkOrigins = ["http://*/*", "https://*/*"];

export async function automaticDarkReaderEnabled(edit = editorProfile()) {
  return (await readSettings("local", autoDarkKey, edit))[autoDarkKey] === true;
}

export async function setAutomaticDarkReader(enabled: boolean) {
  if (
    enabled &&
    !(await chrome.permissions.request({ origins: autoDarkOrigins }))
  )
    throw Error("Allow website access to darken bright pages.");
  await saveAutomaticDarkSetting(enabled);
}

export function automaticDarkSite(url: string) {
  const parsed = URL.parse(url);
  if (
    parsed &&
    (parsed.protocol === "https:" || parsed.protocol === "http:") &&
    !parsed.username &&
    !parsed.password
  )
    return parsed.hostname;
}

export function readExcludedSites(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      (value.slice(0, 512) as unknown[]).filter(
        (site): site is string =>
          typeof site === "string" &&
          site.length <= 253 &&
          !site.includes("*") &&
          automaticDarkSite("https://" + site) === site,
      ),
    ),
  ];
}

export async function automaticDarkExclusions(edit = editorProfile()) {
  return readExcludedSites(
    (await readSettings("local", autoDarkExcludedKey, edit))[
      autoDarkExcludedKey
    ],
  );
}

export function watchDarkExclusions(refresh: () => void) {
  function changed(changes: Record<string, chrome.storage.StorageChange>) {
    const updated = settingChanges(changes, "local", "local", true);
    if (
      autoDarkExcludedKey in updated ||
      learnedKey in changes ||
      repairKey in updated ||
      forcedKey in updated
    )
      refresh();
  }
  chrome.storage.local.onChanged.addListener(changed);
  return () => {
    chrome.storage.local.onChanged.removeListener(changed);
  };
}

export async function resetDarkSite(site: string) {
  const response: unknown = await chrome.runtime.sendMessage({
    type: "mods.auto-dark.include",
    site,
  });
  if (response !== true) throw Error("Couldn’t reset the site rule.");
}

export function isDarkReaderOptions(sender: chrome.runtime.MessageSender) {
  return isOptionsSender(sender) && !sender.tab?.incognito;
}

export async function saveAutomaticDarkSetting(
  enabled: boolean,
  edit?: string,
) {
  if (
    enabled &&
    !(await chrome.permissions.contains({ origins: autoDarkOrigins }))
  )
    throw Error("Allow all-sites access in Browser Mods first.");
  await writeSettings("local", { [autoDarkKey]: enabled }, edit);
}

export const appearanceKey = "mods.autoDark.appearance.v1";
export async function readAppearance() {
  return preferences(
    (await readSettings("local", appearanceKey, editorProfile()))[
      appearanceKey
    ],
  );
}
export async function saveAppearance(value: Preferences, enabled?: boolean) {
  if (
    enabled &&
    !(await chrome.permissions.request({ origins: autoDarkOrigins }))
  )
    throw Error("Allow website access to import automatic darkening.");
  await writeSettings("local", {
    [appearanceKey]: preferences(value),
    ...(enabled === undefined ? {} : { [autoDarkKey]: enabled }),
  });
}
export async function pagePolicy(host: string) {
  const settings = await readSettings("local", [
    appearanceKey,
    repairKey,
    forcedKey,
    autoDarkKey,
    autoDarkExcludedKey,
  ]);
  return {
    css: repairCss(host, settings[repairKey]),
    ...resolveTheme(
      preferences(settings[appearanceKey]),
      host,
      settings[autoDarkKey] === true,
      readExcludedSites(settings[forcedKey]).includes(host),
      readExcludedSites(settings[autoDarkExcludedKey]).includes(host),
    ),
  };
}

export async function automaticRules() {
  const saved = await chrome.storage.local.get([learnedKey, notifiedKey]);
  return [...historySites(saved[learnedKey] ?? saved[notifiedKey])].reverse();
}

export async function manageAutomaticRule(
  site: string,
  action: "always" | "never" | "forget",
) {
  const result: unknown = await chrome.runtime.sendMessage({
    type: "mods.auto-dark.manage",
    site,
    action,
  });
  if (result !== true)
    throw Error(
      "Couldn’t update this rule. Check the manual site lists and try again.",
    );
}
