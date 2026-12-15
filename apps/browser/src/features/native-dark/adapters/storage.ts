import { readSettings } from "../../../platform/storage/settings-profiles";
import {
  nativeThemeGrant,
  nativeThemeKey,
  readDarkRules,
} from "../domain/rules";

export async function readNativeThemeRules(edit?: string) {
  const data = await readSettings("local", nativeThemeKey, edit);
  const rules = readDarkRules(data[nativeThemeKey]);
  return Promise.all(
    rules.map(async (rule) => ({
      ...rule,
      granted: await chrome.permissions.contains(nativeThemeGrant(rule.origin)),
    })),
  );
}
