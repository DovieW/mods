import {
  editorProfile,
  readSettings,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { succeeded } from "../../../contracts/action-messages";
import { commandError } from "../../../core/actions/errors";
import type { OffscreenClient } from "../../../platform/chrome/offscreen";

const key = "mods.copyRootDomain.v1";
const contextMenus = () =>
  chrome.contextMenus as typeof chrome.contextMenus | undefined;
const menu = "mods-copy-root-domain";
const access: chrome.permissions.Permissions = {
  permissions: ["contextMenus"],
};

export async function rootDomainEnabled() {
  const [stored, allowed] = await Promise.all([
    readSettings("local", key, editorProfile()),
    chrome.permissions.contains(access),
  ]);
  return allowed && stored[key] === true;
}

export async function setRootDomainEnabled(enabled: boolean) {
  if (enabled && !(await chrome.permissions.request(access)))
    throw Error("Allow context menus to add Copy Root Domain.");
  await writeSettings("local", { [key]: enabled });
}

export function registerRootDomain(
  document: OffscreenClient,
  report: (command: string, error: unknown) => Promise<unknown>,
) {
  let listening = false;
  let pending = Promise.resolve();
  function copy(info: chrome.contextMenus.OnClickData) {
    if (info.menuItemId !== menu || !info.linkUrl) return;
    const url = info.linkUrl;
    void rootDomainEnabled()
      .then(async (enabled) => {
        if (!enabled) return;
        const result = await document.send("copy-root-domain", { url });
        if (!succeeded(result)) throw commandError("clipboard_failed");
      })
      .catch((error: unknown) => report("copy-root-domain", error));
  }
  function reconcile() {
    pending = pending
      .then(async () => {
        if (!(await chrome.permissions.contains(access)) || !contextMenus()) {
          listening = false;
          return;
        }
        if (!listening) {
          chrome.contextMenus.onClicked.addListener(copy);
          listening = true;
        }
        await chrome.contextMenus.remove(menu).catch(() => {});
        if (await rootDomainEnabled()) {
          await new Promise<void>((resolve, reject) => {
            chrome.contextMenus.create(
              {
                id: menu,
                title: "Copy Root Domain",
                contexts: ["link"],
                targetUrlPatterns: ["http://*/*", "https://*/*"],
              },
              () => {
                if (chrome.runtime.lastError)
                  reject(Error("Could not add Copy Root Domain."));
                else resolve();
              },
            );
          });
        }
      })
      .catch(() => {
        console.error("Browser Mods: Could not update Copy Root Domain.");
      });
  }

  // The optional API may already be present when this worker wakes for a menu click.
  const existing = contextMenus();
  if (existing) {
    existing.onClicked.addListener(copy);
    listening = true;
  }
  chrome.runtime.onStartup.addListener(reconcile);
  chrome.runtime.onInstalled.addListener(reconcile);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && key in changes) reconcile();
  });
  chrome.permissions.onAdded.addListener(({ permissions }) => {
    if (permissions?.includes("contextMenus")) reconcile();
  });
  chrome.permissions.onRemoved.addListener(({ permissions }) => {
    if (permissions?.includes("contextMenus")) reconcile();
  });
}
