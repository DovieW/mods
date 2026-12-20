import { readAiProviderProfile } from "../../ai-provider/public-settings";
import { checkDesktop } from "../../ai-provider/public-options";
import { aiPermission } from "../../../platform/chrome/ai-helper";
import { MEDIA_ORIGINS } from "../../../contracts/media";
export async function register() {
  if (!(await chrome.permissions.request(aiPermission)))
    throw Error("Desktop access was declined.");
  const profile = (await readAiProviderProfile()).id;
  const result = await checkDesktop(profile);
  return { profile, id: result.id };
}
export function shortcuts() {
  return chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
}
export function allowSites() {
  return chrome.permissions.request({ origins: MEDIA_ORIGINS });
}
export function hasSites() {
  return chrome.permissions.contains({ origins: MEDIA_ORIGINS });
}
export function newId() {
  return "local-" + crypto.randomUUID();
}
