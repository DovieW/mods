import { readSettings } from "../../../platform/storage/settings-profiles";
import { parseSettings } from "../domain/hosts";

export const dismissedKey = "mods.domainWarning.dismissed";
export const pendingKey = "mods.domainWarning.pending";
export const settingsKey = "mods.domainWarning.v1";
export const allowedOrigins = ["http://*/*", "https://*/*"];

export async function readDomainWarningSettings(edit?: string) {
  const value = await readSettings("sync", settingsKey, edit);
  return parseSettings(value[settingsKey]);
}

export async function dismissedHosts() {
  const stored: unknown = (await chrome.storage.session.get(dismissedKey))[
    dismissedKey
  ];
  return Array.isArray(stored)
    ? stored.filter((host: unknown): host is string => typeof host === "string")
    : [];
}

export async function hasTabException(host: string, tabId: number) {
  const stored: unknown = (await chrome.storage.session.get(pendingKey))[
    pendingKey
  ];
  return (
    Array.isArray(stored) &&
    stored.some((item: unknown) => {
      if (
        !item ||
        typeof item !== "object" ||
        !("tabId" in item) ||
        item.tabId !== tabId ||
        !("incognito" in item) ||
        item.incognito !== true ||
        !("dismissed" in item)
      )
        return false;
      return Array.isArray(item.dismissed) && item.dismissed.includes(host);
    })
  );
}
