import {
  editorProfile,
  readEditingProfile,
  readSettings,
  settingChanges,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  parseScreenshotLabel,
  screenshotLabelDefaults,
} from "../../../core/clipboard/screenshot-label";
import {
  validatePreferences,
  parsePreferences,
  parsePopupWidth,
  preferenceDefaults,
  type Preferences,
} from "../domain/preferences";
const prefix = "mods.ui.v1.";
export async function readPreferences(edit?: string): Promise<Preferences> {
  const all = await readSettings(
    "sync",
    Object.keys(preferenceDefaults).map((k) => prefix + k),
    edit,
  );
  return parsePreferences(
    Object.fromEntries(
      Object.entries(all)
        .filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => [k.slice(prefix.length), v]),
    ),
  );
}
export async function readPopupWidth() {
  const key = prefix + "popupWidth";
  return parsePopupWidth((await readSettings("sync", key))[key]);
}

export async function savePreference<K extends keyof Preferences>(
  key: K,
  value: Preferences[K],
  edit?: string,
): Promise<void> {
  await writeSettings(
    "sync",
    {
      [prefix + key]: parsePreferences({ [key]: value })[key],
    },
    edit,
  );
}
export async function savePopupLayout(
  items: string[],
  modes: Preferences["popupModes"],
) {
  const next = parsePreferences({ popupItems: items, popupModes: modes });
  await writeSettings("sync", {
    [prefix + "popupItems"]: next.popupItems,
    [prefix + "popupModes"]: next.popupModes,
  });
}
export function watchPreferences(
  callback: () => void,
  field?: keyof Preferences,
) {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    const mapped = settingChanges(
      changes,
      area,
      "sync",
      Boolean(editorProfile()),
    );
    const changed = field
      ? prefix + field in mapped
      : Object.keys(mapped).some((key) => key.startsWith(prefix));
    if (changed) callback();
  };
  chrome.storage.onChanged.addListener(listener);
  return () => {
    chrome.storage.onChanged.removeListener(listener);
  };
}
async function savePreferences(value: Preferences): Promise<void> {
  await writeSettings(
    "sync",
    Object.fromEntries(Object.entries(value).map(([k, v]) => [prefix + k, v])),
  );
}
export async function readScreenshotLabelStyle() {
  const keys = Object.keys(screenshotLabelDefaults);
  const stored = await readSettings(
    "sync",
    keys.map((key) => prefix + key),
  );
  return parseScreenshotLabel(
    Object.fromEntries(keys.map((key) => [key, stored[prefix + key]])),
  );
}
async function importBackupKey() {
  const profile = await readEditingProfile();
  return profile
    ? "mods.ui.importBackup." + profile.id
    : "mods.ui.importBackup";
}
export async function importPreferences(value: unknown): Promise<void> {
  if (!validatePreferences(value)) throw Error("Invalid settings backup.");
  await chrome.storage.local.set({
    [await importBackupKey()]: await readPreferences(editorProfile()),
  });
  await savePreferences(parsePreferences(value));
}
export async function restorePreferences(): Promise<void> {
  const key = await importBackupKey();
  const value: unknown = (await chrome.storage.local.get(key))[key];
  if (!validatePreferences(value))
    throw Error("No previous import to restore.");
  await savePreferences(parsePreferences(value));
}
