import { engines, origins, webUrl } from "../domain/search";
import { readSearchSettings } from "./storage";
import { requestSiteAccess, saveSettings } from "./options";

export async function middleClickPreview(url: string) {
  if (!webUrl(url)) return;
  const [settings, granted] = await Promise.all([
    readSearchSettings(),
    chrome.permissions.contains({ origins }),
  ]);
  return {
    enabled: settings.enabled,
    granted,
    engine:
      Object.entries(engines).find(
        ([, template]) => template === settings.template,
      )?.[0] ?? "Custom search engine",
    availability: !settings.enabled
      ? "Gesture off"
      : granted
        ? "Available on this page"
        : "Site access needed",
  };
}

export async function setMiddleClick(enabled: boolean, grant: boolean) {
  if (enabled && grant && !(await requestSiteAccess()))
    throw Error("Website access was declined.");
  const latest = await readSearchSettings();
  await saveSettings({ ...latest, enabled });
}
