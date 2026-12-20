import { openModsSidebar } from "../../../platform/chrome/side-panel";
import { address, observe, title } from "../domain/library";
import { editEntry } from "../domain/organization";
import { displayTitle, providers, sites } from "../domain/providers";
import { commands, defaults } from "../domain/views";
import { list, options, profile, update } from "./store";
import { synchronize } from "./sync";
import { settings, openMany } from "./tabs";

export async function historyCommand(
  command: string,
  windowId: number,
  tab: chrome.tabs.Tab | undefined,
  search: () => Promise<void>,
) {
  if (tab?.incognito || chrome.extension.inIncognitoContext)
    throw Error("Use a regular window.");
  const slot = commands.findIndex((key) => key === command);
  if (slot < 0) throw Error("Unknown history shortcut.");
  const id = await profile();
  const action = (await options(id)).shortcuts[slot] ?? defaults[slot];
  if (action === "search") {
    try {
      await search();
      return;
    } catch {
      // Some browser surfaces reject both injection and the toolbar popup.
      // Preserve the original filtered-library destination there.
    }
  }
  if (action === "sidebar") {
    try {
      await openModsSidebar(chrome, { windowId }, "history");
      return;
    } catch {
      // A cold worker may lose the browser gesture before settings arrive.
      return chrome.tabs.create({
        windowId,
        url: chrome.runtime.getURL("chatgpt-history.html"),
      });
    }
  }
  if (action === "settings") return settings();
  const site = providers.find((s) => s === action);
  if (site)
    return chrome.tabs.create({
      windowId,
      url:
        sites[site].origin + (site === "claude" ? "/new" : sites[site].start),
    });
  if (action === "group") {
    const pins = (await list(id))
      .filter((e) => e.pin && !e.archived)
      .sort((a, b) => (a.rank ?? a.first) - (b.rank ?? b.first));
    if (pins.length) return openMany(pins, "group", "Pinned chats", tab?.id);
  }
  if (action === "save" || action === "archive") {
    const active =
      tab ?? (await chrome.tabs.query({ active: true, windowId }))[0];
    const link = address(active?.url ?? "");
    if (
      !link ||
      !active?.id ||
      active.incognito ||
      active.pendingUrl ||
      !active.active
    )
      throw Error("Open a conversation or project first.");
    const now = Date.now();
    const name = title(displayTitle(active.title ?? ""));
    await update(id, [
      {
        id: link.id,
        change: (old) => {
          const current =
            old && !old.hidden
              ? old
              : observe(link, name || "Saved chat", now, true);
          return editEntry(
            current,
            action === "archive"
              ? { archived: !current.archived }
              : { pin: !current.pin },
            now,
          );
        },
      },
    ]);
    await synchronize(id);
    return;
  }
  const show =
    action === "searchTab"
      ? "search"
      : action === "library"
        ? ""
        : action === "group"
          ? "pins"
          : action;
  return chrome.tabs.create({
    windowId,
    url: chrome.runtime.getURL(
      "chatgpt-history.html" + (show ? "?show=" + show : ""),
    ),
  });
}
export async function historySummary() {
  const id = await profile(true);
  const config = await options(id);
  return {
    enabledSites: config.sites.length,
    organizationSync: config.sync,
    rememberScroll: config.remember,
  };
}
