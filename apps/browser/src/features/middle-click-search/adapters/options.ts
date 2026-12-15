import {
  editorProfile,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { origins, type defaults } from "../domain/search";
import { readSearchSettings, settingsKey } from "./storage";

export async function loadSettings() {
  const [settings, access] = await Promise.all([
    readSearchSettings(editorProfile()),
    chrome.permissions.contains({ origins }),
  ]);
  return { settings, access };
}

export function requestSiteAccess() {
  return chrome.permissions.request({ origins });
}

export function saveSettings(settings: typeof defaults) {
  return writeSettings("local", { [settingsKey]: settings });
}
