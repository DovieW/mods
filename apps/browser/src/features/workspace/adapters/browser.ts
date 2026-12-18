import { openDestination } from "../../../platform/chrome/destination";
import type { BookmarkPlacement } from "../../../contracts/quick-bookmark";
import { recentActionLog } from "../../../platform/chrome/read-action-log";
import {
  openStyleRepair,
  toggleModsSidebar,
} from "../../../platform/chrome/side-panel";
import { playbackRuntimeKey } from "../../../contracts/playback-speed";
import { editorProfile } from "../../../platform/storage/settings-profiles";
import { allowTabMono } from "../../media/public-ui";
import type {
  BookmarkRequest,
  BookmarkScope,
} from "../../../contracts/quick-bookmark";
import {
  pageScriptsHandoffKey,
  type OptionsSourceTab,
} from "../../../contracts/options-source";
import { SPLIT_SCREENSHOT_ORIGINS } from "../../../contracts/clipboard";
import type {
  SavedGroupRequest,
  SavedGroupSummary,
} from "../../../contracts/worker-messages";
import { succeeded } from "../../../contracts/action-messages";
import {
  actionLogKey,
  readActionLog,
  type ActionLogEntry,
} from "../../../core/actions/logs";
import { commandErrorMessage } from "../../../core/actions/errors";
import { MEDIA_ORIGINS } from "../../../contracts/media";
import { readBrowserCommands } from "../../../platform/chrome/commands";
import {
  readPreferences,
  savePreference,
  savePopupLayout,
  restorePreferences,
  watchPreferences,
} from "./preferences";
const lastOptionsPageKey = "mods.ui.lastOptionsPage";

export function workspaceBrowser() {
  async function openNearSource(
    getUrl: (source: chrome.tabs.Tab | undefined) => string | Promise<string>,
    sourceTabId?: number,
  ) {
    const requested =
      sourceTabId === undefined
        ? undefined
        : await chrome.tabs.get(sourceTabId).catch(() => undefined);
    const source =
      requested ??
      (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    await chrome.tabs.create({
      url: await getUrl(source),
      windowId: source?.windowId,
      index: source ? source.index + 1 : undefined,
    });
  }
  async function requestSavedGroup(request: SavedGroupRequest) {
    const result = await chrome.runtime.sendMessage<
      { target: "background"; type: "saved-group"; request: SavedGroupRequest },
      | { message?: string; error?: string; groups?: SavedGroupSummary[] }
      | undefined
    >({ target: "background", type: "saved-group", request });
    if (typeof result?.error === "string") throw Error(result.error);
    return result;
  }
  return {
    lastOptionsPage() {
      try {
        return localStorage.getItem(lastOptionsPageKey);
      } catch {
        return null;
      }
    },
    rememberOptionsPage(page: string) {
      try {
        localStorage.setItem(lastOptionsPageKey, page);
      } catch {
        // Options remain available if the browser blocks local storage.
      }
    },
    async recentCommands() {
      if (chrome.extension.inIncognitoContext) return [];
      return [
        ...new Set(
          (await recentActionLog())
            .filter((e) => e.level === "info" && !e.source)
            .sort((a, b) => b.at - a.at)
            .map((e) => e.action),
        ),
      ];
    },
    readPreferences: () => readPreferences(editorProfile()),
    savePreference,
    savePopupLayout,
    importInterfaceBackup: async (text: string) => {
      const { importInterfaceBackup } = await import("./interface-backup");
      await importInterfaceBackup(text);
    },
    restorePreferences,
    watchPreferences,
    watchPlaybackAvailability(update: (enabled: boolean) => void) {
      let active = true;
      let updated = false;
      const enabled = (value: unknown) =>
        Boolean(
          value &&
          typeof value === "object" &&
          "settings" in value &&
          value.settings &&
          typeof value.settings === "object" &&
          "enabled" in value.settings &&
          value.settings.enabled === true,
        );
      function onChange(
        changes: Record<string, chrome.storage.StorageChange>,
        area: string,
      ) {
        if (area !== "local" || !(playbackRuntimeKey in changes)) return;
        updated = true;
        update(enabled(changes[playbackRuntimeKey].newValue));
      }
      chrome.storage.onChanged.addListener(onChange);
      void chrome.storage.local
        .get(playbackRuntimeKey)
        .then((result) => {
          if (active && !updated) update(enabled(result[playbackRuntimeKey]));
        })
        .catch(() => {});
      return () => {
        active = false;
        chrome.storage.onChanged.removeListener(onChange);
      };
    },
    watchUsage(update: (entries: ActionLogEntry[]) => void) {
      if (chrome.extension.inIncognitoContext) return () => {};
      return this.watchLogs(update, () => {});
    },
    watchLogs(update: (entries: ActionLogEntry[]) => void, fail: () => void) {
      let active = true;
      let changed = false;
      function onChange(
        changes: Record<string, chrome.storage.StorageChange>,
        area: string,
      ) {
        if (area !== "local" || !(actionLogKey in changes)) return;
        changed = true;
        update(readActionLog(changes[actionLogKey].newValue, Date.now()));
      }
      chrome.storage.onChanged.addListener(onChange);
      void chrome.storage.local.get(actionLogKey).then(
        (stored) => {
          if (active && !changed)
            update(readActionLog(stored[actionLogKey], Date.now()));
        },
        () => {
          if (active && !changed) fail();
        },
      );
      return () => {
        active = false;
        chrome.storage.onChanged.removeListener(onChange);
      };
    },
    commands: () => readBrowserCommands(chrome.commands),
    async run(
      command: string,
      windowId?: number,
      destination?: { placement: BookmarkPlacement; tabId: number },
    ) {
      if (
        command === "repair-site-style" ||
        command === "open-assistant" ||
        command === "toggle-side-panel"
      ) {
        const currentWindow =
          windowId === undefined
            ? await chrome.windows.getCurrent()
            : undefined;
        const target = windowId ?? currentWindow?.id;
        if (
          target === undefined ||
          currentWindow?.incognito ||
          chrome.extension.inIncognitoContext
        )
          throw Error("Open AI Assistant in a regular Chrome window.");
        if (command === "repair-site-style")
          return openStyleRepair({ windowId: target });
        await toggleModsSidebar(
          chrome,
          { windowId: target },
          command === "open-assistant",
        );
        return;
      }
      if (command === "toggle-tab-mono" && !(await allowTabMono()))
        throw Error("Tab audio access declined.");
      if (
        command === "pause-all-tabs" &&
        !(await chrome.permissions.request({ origins: MEDIA_ORIGINS }))
      )
        throw Error("Site access declined.");
      const result: unknown = await chrome.runtime.sendMessage({
        target: "background",
        type: "run-command",
        command,
        ...(destination ? { destination } : {}),
      });
      if (!succeeded(result))
        throw Error(
          commandErrorMessage(
            result &&
              typeof result === "object" &&
              "code" in result &&
              typeof result.code === "string"
              ? result.code
              : "action_failed",
          ),
        );
    },
    async siteAction(request: {
      action: import("../../../contracts/site-actions").SiteAction;
      id: number;
      url: string;
    }) {
      const result: unknown = await chrome.runtime.sendMessage({
        target: "background",
        type: "site-action",
        request,
      });
      if (!succeeded(result))
        throw Error(
          result &&
            typeof result === "object" &&
            "code" in result &&
            typeof result.code === "string" &&
            result.code !== "action_failed"
            ? commandErrorMessage(result.code)
            : "Couldn’t save the site rule. Check site access and rule limits in settings.",
        );
    },
    async bookmark(request: BookmarkRequest) {
      const result: unknown = await chrome.runtime.sendMessage({
        target: "background",
        type: "bookmark",
        request,
      });
      if (!succeeded(result))
        throw Error(
          commandErrorMessage(
            result && typeof result === "object" && "code" in result
              ? result.code
              : undefined,
          ),
        );
    },
    async chatLinks(
      q: string,
      group:
        "all" | "pins" | "open" | "projects" | "chats" | "recent" | "archived",
      chatgpt: boolean,
    ) {
      return (await import("../../chatgpt-history/public-options")).palette(
        q,
        group,
        chatgpt,
      );
    },
    async openChat(
      source: { id: number; url: string },
      item: { id: string; url: string },
      where: "window" | "near" | "current" | "end" = "current",
    ) {
      const tab = await chrome.tabs.get(source.id);
      if (
        !tab.active ||
        tab.incognito ||
        tab.url !== source.url ||
        tab.windowId !== (await chrome.windows.getCurrent()).id
      )
        throw Error("The source tab changed.");
      await (
        await import("../../chatgpt-history/public-options")
      ).open(item, where === "near" ? "adjacent" : where, source.id);
    },
    async currentTab() {
      const [t] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      return {
        id: t?.id,
        windowId: t?.windowId,
        url: t?.url ?? "",
        incognito: t?.incognito === true,
      };
    },
    async sourceTab(
      id: number,
      token?: string,
    ): Promise<OptionsSourceTab | undefined> {
      const handoffKey = pageScriptsHandoffKey(id);
      const handoff = token
        ? await chrome.storage.session.get(handoffKey)
        : undefined;
      const [source, own] = await Promise.all([
        chrome.tabs.get(id).catch(() => undefined),
        chrome.tabs.getCurrent(),
      ]);
      if (
        !source?.url ||
        !own ||
        source.windowId !== own.windowId ||
        source.incognito !== own.incognito
      )
        return undefined;
      const tab = {
        id,
        url: source.url,
        windowId: source.windowId,
        incognito: source.incognito,
      };
      if (token) {
        const saved: unknown = handoff?.[handoffKey];
        if (!saved || typeof saved !== "object") return;
        const { nonce, url, windowId, incognito, expiresAt } = saved as Record<
          string,
          unknown
        >;
        if (
          source.pendingUrl ||
          nonce !== token ||
          url !== tab.url ||
          windowId !== tab.windowId ||
          incognito !== tab.incognito ||
          typeof expiresAt !== "number" ||
          !(expiresAt > Date.now())
        )
          return;
      }
      return tab;
    },
    async tabs() {
      return (await chrome.tabs.query({ currentWindow: true })).map((t) => ({
        id: t.id ?? -1,
        title: t.title ?? "Untitled tab",
        url: t.url ?? "",
      }));
    },
    async focus(id: number) {
      const result: unknown = await chrome.runtime.sendMessage({
        target: "background",
        type: "focus-tab",
        tabId: id,
      });
      if (!succeeded(result)) throw Error("This tab is no longer available.");
    },
    async tryCenteredPalette(scope?: BookmarkScope) {
      const result: unknown = await chrome.runtime.sendMessage({
        target: "background",
        type: "try-centered-palette",
        scope,
      });
      return succeeded(result);
    },
    async listSavedGroups() {
      const result = await requestSavedGroup({ action: "list" });
      if (!Array.isArray(result?.groups))
        throw Error("Could not load saved groups.");
      return result.groups;
    },
    async changeSavedGroup(
      request: Exclude<SavedGroupRequest, { action: "list" }>,
    ) {
      const result = await requestSavedGroup(request);
      if (typeof result?.message !== "string")
        throw Error(
          "Could not change this saved group. Reopen the picker and try again.",
        );
      return result.message;
    },
    async groupAction(
      groupId: number,
      windowId: number,
      action: "jump" | "new-tab",
    ) {
      const result: unknown = await chrome.runtime.sendMessage({
        target: "background",
        type: "tab-group-action",
        groupId,
        windowId,
        action,
      });
      if (!succeeded(result))
        throw Error(
          "This tab group changed. Reopen the group picker and try again.",
        );
    },
    hasHistory: () => chrome.permissions.contains({ permissions: ["history"] }),
    requestHistory: () =>
      chrome.permissions.request({ permissions: ["history"] }),
    async history(query: string) {
      if (
        !query.trim() ||
        chrome.extension.inIncognitoContext ||
        !(await chrome.permissions.contains({ permissions: ["history"] }))
      )
        return [];
      return (
        await chrome.history.search({
          text: query.trim(),
          startTime: 0,
          maxResults: 50,
        })
      ).flatMap((item) => {
        const url = URL.parse(item.url ?? "");
        if (
          !url ||
          !["https:", "http:"].includes(url.protocol) ||
          url.username ||
          url.password
        )
          return [];
        return [
          {
            id: item.id,
            title: item.title || url.hostname,
            url: url.href,
            detail: url.host + url.pathname,
          },
        ];
      });
    },
    async bookmarks(query: string) {
      if (!(await chrome.permissions.contains({ permissions: ["bookmarks"] })))
        return [];
      return (await chrome.bookmarks.search(query))
        .filter((b) => b.url)
        .slice(0, 50)
        .map((b) => ({ id: b.id, title: b.title, url: b.url ?? "" }));
    },
    requestBookmarks: () =>
      chrome.permissions.request({ permissions: ["bookmarks"] }),
    async openPage(
      source: BookmarkRequest["source"],
      target: { settings: string } | { url: string },
      placement: BookmarkPlacement,
    ) {
      const tab = await chrome.tabs.get(source.id);
      if (
        tab.url !== source.url ||
        tab.windowId !== (await chrome.windows.getCurrent()).id
      )
        throw Error("The source tab changed.");
      const url =
        "settings" in target
          ? chrome.runtime.getURL(
              "options.html#" + encodeURIComponent(target.settings),
            )
          : target.url;
      if ("url" in target && !/^https?:\/\//i.test(url))
        throw Error("Only web history can be opened.");
      await openDestination(chrome.tabs, tab, url, placement);
    },
    open: (url: string) => chrome.tabs.create({ url }),
    openOptions(hash: string, sourceTabId?: number) {
      return openNearSource((source) => {
        const url = new URL(chrome.runtime.getURL("options.html"));
        if (source?.id !== undefined)
          url.searchParams.set("sourceTab", String(source.id));
        url.hash = hash;
        return url.href;
      }, sourceTabId);
    },
    openChromeDetails(sourceTabId?: number) {
      return openNearSource(
        () => `chrome://extensions/?id=${chrome.runtime.id}`,
        sourceTabId,
      );
    },
    editKeys: () =>
      chrome.tabs.create({ url: "chrome://extensions/shortcuts" }),
    error: async () =>
      (await chrome.storage.session.get("lastError")).lastError as
        { code: string; command: string } | undefined,
    hasSplitScreenshotAccess: () =>
      chrome.permissions.contains({ origins: SPLIT_SCREENSHOT_ORIGINS }),
    allowSplitScreenshots: () =>
      chrome.permissions.request({ origins: SPLIT_SCREENSHOT_ORIGINS }),
  };
}
export type WorkspacePort = ReturnType<typeof workspaceBrowser>;
