import type { Tab } from "../../contracts/browser";

// Chrome snapshots the document title on discard. A normal reload restores it.
export async function discardWithMarker(
  api: typeof chrome,
  tab: Tab,
  guard?: () => Promise<boolean>,
) {
  let original: string | undefined;
  if (
    !tab.active &&
    !tab.frozen &&
    !tab.discarded &&
    /^https?:/.test(tab.url)
  ) {
    try {
      const [frame] = await api.scripting.executeScript({
        target: { tabId: tab.id },
        args: [tab.url],
        func: (url: string) => {
          if (
            location.href !== url ||
            !document.title ||
            document.title.startsWith("⏸︎ ")
          )
            return;
          const title = document.title;
          document.title = "⏸︎ " + title;
          return title;
        },
      });
      original = frame?.result;
    } catch {
      /* No site access. Discard still works. */
    }
  }
  let discarded = false;
  try {
    if (guard && !(await guard())) return;
    const fresh = await api.tabs.get(tab.id);
    if (
      fresh.active ||
      fresh.pendingUrl ||
      fresh.url !== tab.url ||
      fresh.windowId !== tab.windowId ||
      fresh.discarded ||
      (!tab.pinned && fresh.pinned) ||
      (!tab.audible && fresh.audible)
    )
      return;
    const result = await api.tabs.discard(tab.id);
    discarded = Boolean(result?.discarded);
    return result;
  } finally {
    if (!discarded && original !== undefined)
      await api.scripting
        .executeScript({
          target: { tabId: tab.id },
          args: [tab.url, original],
          func: (url: string, title: string) => {
            if (location.href === url && document.title === "⏸︎ " + title)
              document.title = title;
          },
        })
        .catch(() => undefined);
  }
}
