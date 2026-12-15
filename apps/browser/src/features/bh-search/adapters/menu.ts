import { optionalContextMenu } from "../../../platform/chrome/optional-context-menu";

export const bhSearch = optionalContextMenu("mods.bhSearch.v1", {
  id: "mods-search-bh",
  title: "Search B&H for selection",
  contexts: ["selection"],
  documentUrlPatterns: ["http://*/*", "https://*/*"],
});

export function registerBhSearch() {
  bhSearch.register(async ({ selectionText }, source) => {
    const query = selectionText?.trim();
    if (!query || query.length > 500 || source?.id === undefined) return;
    const url = new URL("https://www.bhphotovideo.com/c/search");
    url.search = new URLSearchParams({
      Ntt: query,
      N: "0",
      InitialSearch: "yes",
      sts: "ma",
    }).toString();
    await chrome.tabs.create({
      windowId: source.windowId,
      openerTabId: source.id,
      url: url.href,
    });
  });
}
