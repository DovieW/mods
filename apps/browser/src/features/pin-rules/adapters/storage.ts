import { readSettings } from "../../../platform/storage/settings-profiles";
import { readPinRules } from "../domain/rules";

export const pinRulesKey = "mods.pinRules.v1";

export async function loadPinRules(edit?: string) {
  const stored = await readSettings("local", pinRulesKey, edit);
  return readPinRules(stored[pinRulesKey]);
}
