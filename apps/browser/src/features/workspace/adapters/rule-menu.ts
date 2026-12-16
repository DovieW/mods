import { optionalContextMenu } from "../../../platform/chrome/optional-context-menu";
export const rulesMenu = optionalContextMenu("mods.rules.menu.v1", {
  id: "mods-rules-for-site",
  title: "Rules for this site",
  contexts: ["page"],
  documentUrlPatterns: ["https://*/*", "http://*/*"],
});
export function registerRulesMenu() {
  rulesMenu.register(async (_, tab) => {
    if (!tab?.id || tab.incognito) return;
    const url = new URL(chrome.runtime.getURL("options.html"));
    url.searchParams.set("sourceTab", String(tab.id));
    url.hash = "Rules|this-site";
    await chrome.tabs.create({
      windowId: tab.windowId,
      index: tab.index + 1,
      url: url.href,
    });
  });
}
