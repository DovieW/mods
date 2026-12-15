import {
  editorProfile,
  readSettings,
  settingChanges,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { listenerScope } from "../../../platform/chrome/listeners";
import {
  TAB_SETTINGS_PREFIX,
  TAB_SETTINGS_DEFAULTS,
  normalizeTabSettings,
} from "../domain/settings";
import type { TabSettings } from "../../../contracts/browser";

export function createTabSettings(storage: typeof chrome.storage) {
  async function readTabSettings(edit = editorProfile()) {
    const names = Object.keys(TAB_SETTINGS_DEFAULTS);
    const stored = await readSettings(
      "sync",
      names.map((name) => TAB_SETTINGS_PREFIX + name),
      edit,
      storage,
    );
    return normalizeTabSettings(
      Object.fromEntries(
        names.map((name) => [name, stored[TAB_SETTINGS_PREFIX + name]]),
      ),
    );
  }

  async function saveTabSettings(
    patch: Partial<TabSettings>,
    edit = editorProfile(),
  ) {
    const normalized = normalizeTabSettings(patch);
    // Each setting has its own sync key, so changing the pause on one device
    // doesn't overwrite an unrelated setting changed on another device.
    const values: Record<string, unknown> = {};
    for (const name of Object.keys(
      TAB_SETTINGS_DEFAULTS,
    ) as (keyof TabSettings)[]) {
      if (!Object.hasOwn(patch, name)) continue;
      if (patch[name] !== normalized[name])
        throw new Error("Invalid tab switching setting");
      values[TAB_SETTINGS_PREFIX + name] = patch[name];
    }
    await writeSettings("sync", values, edit, storage);
  }

  return { readTabSettings, saveTabSettings };
}

export function tabSettingsClient() {
  const scope = listenerScope();
  return {
    ...createTabSettings(chrome.storage),
    watch: (
      callback: (
        changes: Record<string, chrome.storage.StorageChange>,
        area: string,
      ) => void,
    ) => {
      scope.listen(chrome.storage.onChanged, (changes, area) => {
        const mapped = settingChanges(
          changes,
          area,
          "sync",
          Boolean(editorProfile()),
        );
        if (Object.keys(mapped).length) callback(mapped, "sync");
      });
    },
    dispose: () => {
      scope.dispose();
    },
  };
}
