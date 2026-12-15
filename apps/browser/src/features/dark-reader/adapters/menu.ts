import { commandError } from "../../../core/actions/errors";
import { optionalContextMenu } from "../../../platform/chrome/optional-context-menu";
import { inspectPageBrightness } from "../../../platform/chrome/page-brightness";

const helper = "com.doview.browser_mods";
const desktopAccess: chrome.permissions.Permissions = {
  permissions: ["nativeMessaging"],
};

const menu = optionalContextMenu(
  "mods.darkReaderMenu.v1",
  {
    id: "mods-toggle-dark-reader",
    title: "Dark Reader for this bright page",
    contexts: ["page"],
    documentUrlPatterns: ["http://*/*", "https://*/*"],
  },
  ["nativeMessaging"],
);

export const darkReaderMenuEnabled = menu.enabled;
export const setDarkReaderMenu = menu.set;

export function registerDarkReader(
  report: (action: string, error: unknown) => Promise<void>,
) {
  let running = false;
  menu.register(async ({ pageUrl }, source) => {
    const id = source?.id;
    if (
      id === undefined ||
      !source ||
      source.incognito ||
      !source.active ||
      source.pendingUrl ||
      pageUrl !== source.url ||
      running
    )
      return;
    const windowId = source.windowId;
    const tabId = id;
    async function sameTab() {
      const [tab, window] = await Promise.all([
        chrome.tabs.get(tabId),
        chrome.windows.get(windowId),
      ]);
      return (
        tab.active &&
        !tab.incognito &&
        !tab.pendingUrl &&
        tab.url === pageUrl &&
        tab.windowId === windowId &&
        window.focused &&
        window.type === "normal"
      );
    }

    running = true;
    try {
      if (!(await sameTab())) throw commandError("invalid_target");
      if (!(await chrome.permissions.contains(desktopAccess)))
        throw commandError("dark_reader_helper");
      const [reading] = await chrome.scripting.executeScript({
        target: { tabId: id },
        func: inspectPageBrightness,
      });
      if (!reading || reading.result !== "bright")
        throw commandError("dark_reader_brightness");
      const confirmation = await chrome.scripting.executeScript({
        target: { tabId: id, documentIds: [reading.documentId] },
        func: inspectPageBrightness,
      });
      if (confirmation[0]?.result !== "bright" || !(await sameTab()))
        throw commandError("dark_reader_brightness");
      if (
        (await chrome.commands.getAll()).some(
          ({ shortcut }) => shortcut === "Alt+Shift+E",
        )
      )
        throw commandError("dark_shortcut_conflict");
      const response: unknown = await chrome.runtime
        .sendNativeMessage(helper, {
          action: "dark-reader-toggle-site",
          expires: Date.now() + 1200,
        })
        .catch(() => undefined);
      if (
        !response ||
        typeof response !== "object" ||
        !("ok" in response) ||
        response.ok !== true
      )
        throw commandError("dark_reader_helper");
    } catch (failure) {
      await report("dark-reader-toggle-site", failure);
    } finally {
      running = false;
    }
  });
}
