import { quotes } from "../domain/quote";
import { pageId, type PageId, settings, type Settings } from "../domain/pages";

const key = "mods.newTab.page.v1";
const prefix = "mods.newTab.scene.v1.";
export function readChoice() {
  let page: PageId = "chat";
  try {
    page = pageId(localStorage.getItem(key));
    const data: unknown = JSON.parse(
      localStorage.getItem(prefix + page) ?? "null",
    );
    return { page, ...settings(data, quotes.length) };
  } catch {
    return { page, ...settings(null, quotes.length) };
  }
}
export function customize(page: PageId, options: Settings) {
  localStorage.setItem(
    prefix + page,
    JSON.stringify(settings(options, quotes.length)),
  );
}
export function choosePage(page: PageId) {
  if (page === "chat") localStorage.removeItem(key);
  else localStorage.setItem(key, page);
}
export function watchChoice(refresh: () => void) {
  function changed(event: StorageEvent) {
    if (
      event.key === key ||
      event.key?.startsWith(prefix) ||
      event.key === null
    )
      refresh();
  }
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener("storage", changed);
  };
}
export async function openChromePage() {
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id === undefined) throw Error("Missing New Tab");
  await chrome.tabs.update(tab.id, { url: "chrome://new-tab-page/" });
}
