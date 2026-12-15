import { inspectPageBrightness } from "../../../platform/chrome/page-brightness";
import { nativeThemeKey, readDarkRules } from "../domain/rules";
import { chooseDarkControl } from "./control";
import { restoreThemePath } from "./appearance";

export async function restoreSiteTheme() {
  if (chrome.extension.inIncognitoContext) return false;
  const saved = await chrome.storage.local.get(nativeThemeKey);
  const rule = readDarkRules(saved[nativeThemeKey]).find(
    ({ origin, enabled }) => enabled && origin === location.origin,
  );
  if (!rule || inspectPageBrightness() !== "bright") return false;
  if (rule.control.kind === "appearance")
    await restoreThemePath(rule.control.path, rule.control.label);
  else chooseDarkControl(rule.control);
  return true;
}
