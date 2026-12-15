import {
  editorProfile,
  settingChanges,
} from "../../../platform/storage/settings-profiles";
import { domainWarningRequest } from "./client";
import {
  allowedOrigins,
  readDomainWarningSettings,
  settingsKey,
} from "./storage";

export async function readWarningOptions() {
  const [settings, granted] = await Promise.all([
    readDomainWarningSettings(editorProfile()),
    chrome.permissions.contains({ origins: allowedOrigins }),
  ]);
  return { ...settings, granted };
}

export async function changeWarningEnabled(enabled: boolean) {
  if (
    enabled &&
    !(await chrome.permissions.request({ origins: allowedOrigins }))
  )
    throw Error("Allow site access to show domain warnings.");
  await domainWarningRequest("enabled", { value: enabled });
}

export function watchWarningOptions(refresh: () => void) {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (Object.hasOwn(settingChanges(changes, area, "sync", true), settingsKey))
      refresh();
  };
  chrome.storage.onChanged.addListener(listener);
  chrome.permissions.onAdded.addListener(refresh);
  chrome.permissions.onRemoved.addListener(refresh);
  return () => {
    chrome.storage.onChanged.removeListener(listener);
    chrome.permissions.onAdded.removeListener(refresh);
    chrome.permissions.onRemoved.removeListener(refresh);
  };
}
