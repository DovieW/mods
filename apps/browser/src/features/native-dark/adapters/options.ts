import {
  editorProfile,
  settingChanges,
} from "../../../platform/storage/settings-profiles";
import { nativeThemeGrant, nativeThemeKey } from "../domain/rules";
import { readNativeThemeRules as loadRules } from "./storage";

export const readNativeThemeRules = () => loadRules(editorProfile());

export function watchNativeThemeRules(refresh: () => void) {
  function changed(changes: Record<string, chrome.storage.StorageChange>) {
    if (nativeThemeKey in settingChanges(changes, "local", "local", true))
      refresh();
  }
  chrome.storage.local.onChanged.addListener(changed);
  chrome.permissions.onAdded.addListener(refresh);
  chrome.permissions.onRemoved.addListener(refresh);
  return () => {
    chrome.storage.local.onChanged.removeListener(changed);
    chrome.permissions.onAdded.removeListener(refresh);
    chrome.permissions.onRemoved.removeListener(refresh);
  };
}

export async function changeNativeThemeRule(
  origin: string,
  action: "enable" | "disable" | "remove",
) {
  if (
    action === "enable" &&
    !(await chrome.permissions.request(nativeThemeGrant(origin)))
  )
    throw Error("Allow access to this site to use the dark-theme rule.");
  const response: unknown = await chrome.runtime.sendMessage({
    type: "mods.nativeDark.rule",
    origin,
    action,
  });
  if (response !== true) throw Error("Couldn’t update this dark-theme rule.");
}
