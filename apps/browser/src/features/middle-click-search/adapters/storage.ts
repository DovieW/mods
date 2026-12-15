import { readSettings } from "../../../platform/storage/settings-profiles";
import { preferences } from "../domain/search";
export const settingsKey = "mods.middleClickSearch.v1";
export const scopeKey = "mods.middleClickSearch.active.v1";

export async function readSearchSettings(edit?: string) {
  return preferences(
    (await readSettings("local", settingsKey, edit))[settingsKey],
  );
}
