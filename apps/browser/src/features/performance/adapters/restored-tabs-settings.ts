import { PAUSE_RESTORED_TABS_KEY } from "../../../contracts/performance";

const sessions: chrome.permissions.Permissions = { permissions: ["sessions"] };

export async function readRestoredTabsSettings() {
  const [storage, windowAccess] = await Promise.all([
    chrome.storage.local.get(PAUSE_RESTORED_TABS_KEY),
    chrome.permissions.contains(sessions),
  ]);
  return {
    enabled: storage[PAUSE_RESTORED_TABS_KEY] === true,
    windowAccess,
  };
}

export function savePauseRestoredTabs(enabled: boolean) {
  return chrome.storage.local.set({ [PAUSE_RESTORED_TABS_KEY]: enabled });
}

export function setRestoredWindowAccess(allow: boolean) {
  return allow
    ? chrome.permissions.request(sessions)
    : chrome.permissions.remove(sessions);
}

export function watchRestoredTabsSettings(refresh: () => void) {
  function onStorage(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (area === "local" && PAUSE_RESTORED_TABS_KEY in changes) refresh();
  }
  function onPermission(change: chrome.permissions.Permissions) {
    if (change.permissions?.includes("sessions")) refresh();
  }
  chrome.storage.onChanged.addListener(onStorage);
  chrome.permissions.onAdded.addListener(onPermission);
  chrome.permissions.onRemoved.addListener(onPermission);
  return () => {
    chrome.storage.onChanged.removeListener(onStorage);
    chrome.permissions.onAdded.removeListener(onPermission);
    chrome.permissions.onRemoved.removeListener(onPermission);
  };
}
