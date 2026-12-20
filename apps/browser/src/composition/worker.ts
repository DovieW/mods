import { createRoutines, refreshPublisher } from "../features/routines/public";
import { historyCommand } from "../features/chatgpt-history/public";
import {
  isAssistantPanel,
  openStyleRepair,
  toggleModsSidebar,
} from "../platform/chrome/side-panel";
import {
  actOnPlayback,
  playbackConfig,
  playbackTargets,
} from "../features/playback-speed/public";
import {
  playbackCommands,
  type PlaybackAction,
} from "../contracts/playback-speed";
import { openPageScripts } from "../platform/chrome/page-scripts";
import {
  createInstantBookmark,
  performBookmark,
  performYouTubeBookmark,
} from "../features/quick-bookmark/public";
import {
  authorizeLauncher,
  registerRulesMenu,
  openPalette,
  tryCenteredPalette,
  readPreferences,
  readScreenshotLabelStyle,
  actionSection,
} from "../features/workspace/public";
import { assistantCommandAccess } from "../core/actions/assistant";
import { actionRegistry } from "../core/actions/registry";
import type { FeatureActivity } from "../core/actions/logs";
import { listenerScope } from "../platform/chrome/listeners";
import { MEDIA_ORIGINS } from "../contracts/media";
import { pageScriptsHandoffKey } from "../contracts/options-source";
import { parseWorkerMessage } from "../contracts/worker-messages";
import type { TabLoads } from "../contracts/tab-load";
import type { BrowserPort } from "../platform/chrome/browser";
import { openDestination } from "../platform/chrome/destination";
import { PERFORMANCE_PAGE } from "../contracts/performance";
import type { BookmarkPlacement } from "../contracts/quick-bookmark";
import type { CommandContext, CommandHandler } from "../contracts/browser";
import { createCommandFeedback } from "../platform/chrome/command-feedback";
import { createActionLog } from "../platform/chrome/action-log";
import { createContextService } from "../platform/chrome/context";
import { commandError, commandErrorCode } from "../core/actions/errors";
import {
  createPerformance,
  registerPageAlertActions,
} from "../features/performance/public";
import {
  actOnGroup,
  createTabs,
  savedGroupAction,
  matchesPopupDiscardScope,
} from "../features/tabs/public";
import {
  createFullPage,
  createClipboard,
  createPageMarkdown,
} from "../features/clipboard/public";
import { COPY_PAGE_MARKDOWN } from "../contracts/page-markdown";
import { moveTabToDesktop } from "../features/virtual-desktop/public";
import { createOffscreenClient } from "../platform/chrome/offscreen";
import { registerRootDomain } from "../features/domain-copy/public";
import { createMedia, createTabMono } from "../features/media/public";
import { internalCommandId, type CommandId } from "../core/actions/catalog";
import { CHATGPT_ATTACHMENT_COMMAND } from "../contracts/chatgpt-screenshot";
import { createChatgptScreenshot } from "../features/chatgpt-screenshot/public";
import { chatgptMarkdownCommands } from "../contracts/chatgpt-markdown";
import { createChatgptMarkdown } from "../features/chatgpt-markdown/public";

import { changeSite } from "./site-actions";
import { siteGroup } from "../contracts/site-actions";
import { toggleSiteDark } from "../features/dark-reader/public";
import { editOryx } from "../features/oryx/public";
import { createPageImages } from "../features/page-images/public";

const sourceSensitiveCommands = [
  "routine-1",
  "routine-2",
  "routine-3",
  "toggle-site-dark",
  "oryx-macro",
  "page-images",
  "page-scripts",
  "discard-domain-tabs",
  "discard-domain-and-subdomain-tabs",
  CHATGPT_ATTACHMENT_COMMAND,
  COPY_PAGE_MARKDOWN,
  chatgptMarkdownCommands.copy,
  chatgptMarkdownCommands.download,
  "profile-current-tab",
  "toggle-tab-mono",
  ...Object.keys(playbackCommands),
  "move-tab-desktop-left",
  "move-tab-desktop-right",
  "copy-full-page-screenshot",
  "copy-full-page-fast",
  "copy-full-page-scroll",
  "instant-bookmark",
];

export function createWorker(
  chrome: BrowserPort,
  customNewTab = false,
  openTab: TabLoads["open"] = (options) => chrome.tabs.create(options),
) {
  const scope = listenerScope();
  const NONE = -1;
  const { commandContext, resolveWindow } = createContextService(chrome);
  const performance = createPerformance(chrome);
  const tabs = createTabs(
    chrome,
    (count, incognito) => {
      performance.confirmed(count, incognito);
    },
    customNewTab,
  );
  const {
    enqueueHistory,
    finishTabWalk,
    duplicateTabs,
    discardTabs,
    setPinned,
    createNewTab,
    moveSide,
    moveEdge,
    cycleWindows,
    switchToLastTab,
    walkRecentTabs,
    moveAllGroups,
    cycleGroups,
  } = tabs;
  const offscreen = createOffscreenClient(chrome);
  const chatgptMarkdown = createChatgptMarkdown(chrome, offscreen);
  const clipboard = createClipboard(
    chrome,
    readScreenshotLabelStyle,
    tabs.activateWithoutHistory,
    offscreen,
  );
  const fullPage = createFullPage(chrome, clipboard, readPreferences);
  const log = createActionLog(chrome.storage.local);
  function recordFeatureOutcome(action: FeatureActivity, ok: boolean) {
    return log(
      ok
        ? { action, level: "info" }
        : {
            action,
            level: "error",
            code:
              action === "meeting-notes"
                ? "meeting_failed"
                : "voice_note_failed",
          },
    );
  }
  const chatgptScreenshot = createChatgptScreenshot(
    chrome,
    clipboard,
    readPreferences,
    (code) => log({ action: "chatgpt-browser", level: "error", code }),
  );
  const mono = createTabMono(chrome, offscreen);
  const { muteAllTabs, pauseAllTabs, pauseTab } = createMedia(chrome);
  let commandQueue: Promise<unknown> = Promise.resolve();
  let youtubeQueue: Promise<void> = Promise.resolve();
  function enqueueCommand<T>(task: () => Promise<T>): Promise<T> {
    const result = commandQueue.then(task);
    commandQueue = result.catch(() => undefined);
    return result;
  }
  const feedback = createCommandFeedback(chrome);
  const { report: reportError, clear: clearError } = feedback;
  function captureDiscardSource() {
    return chrome.tabs
      .query({ active: true, lastFocusedWindow: true, windowType: "normal" })
      .then(
        ([tab]) => tab,
        () => undefined,
      );
  }
  function fullPageHandler(method?: "fast" | "scroll"): CommandHandler {
    return ({ active }, _granted, source) => {
      if (
        !active ||
        active.pendingUrl ||
        (source &&
          (active.id !== source.id ||
            active.url !== source.url ||
            active.windowId !== source.windowId))
      )
        throw commandError("invalid_target");
      return fullPage.run(active, method);
    };
  }
  function playbackCommand(action: PlaybackAction): CommandHandler {
    return async ({ active }, _granted, source) => {
      if (
        !active ||
        (source &&
          (active.id !== source.id ||
            active.url !== source.url ||
            active.incognito !== source.incognito))
      )
        throw commandError("invalid_target");
      const config = await playbackConfig(chrome);
      const target =
        config && (await playbackTargets(chrome, active, config))[0];
      if (!target || !(await actOnPlayback(chrome, active, target, action)))
        throw commandError("playback_unavailable");
    };
  }

  const searchHistory = () => openPalette(chrome, "history-search");
  const historyShortcut =
    (key: string): CommandHandler =>
    ({ window, active }) => {
      if (window.incognito) throw commandError("invalid_target");
      return historyCommand(key, window.id, active, searchHistory);
    };
  const routines = createRoutines(
    chrome,
    openTab,
    () => commandContext(false, "active"),
    pauseAllTabs,
    readPreferences,
  );
  const handlers: Record<CommandId, CommandHandler> = {
    "routine-1": routines.slot(1),
    "routine-2": routines.slot(2),
    "routine-3": routines.slot(3),
    "chat-history-1": historyShortcut("chat-history-1"),
    "chat-history-2": historyShortcut("chat-history-2"),
    "chat-history-3": historyShortcut("chat-history-3"),

    "toggle-side-panel": ({ window }) => {
      if (window.incognito) throw commandError("invalid_target");
      return toggleModsSidebar(chrome, { windowId: window.id });
    },
    "repair-site-style": ({ window }) => {
      if (window.incognito) throw commandError("invalid_target");
      return openStyleRepair({ windowId: window.id });
    },
    "open-assistant": ({ window }) => {
      if (window.incognito) throw commandError("invalid_target");
      return toggleModsSidebar(chrome, { windowId: window.id }, true);
    },
    "open-palette": () => openPalette(chrome),
    "page-scripts": ({ active }, _granted, source) =>
      openPageScripts(chrome, active, source),
    "open-performance": ({ window }) =>
      performance.open(window.id, window.incognito),
    "profile-current-tab": ({ active }, _granted, source) => {
      if (source && (source.id !== active?.id || source.url !== active?.url))
        throw commandError("invalid_target");
      return performance.profile(source ?? active);
    },
    "save-bookmark": () => openPalette(chrome, "folders"),
    "instant-bookmark": createInstantBookmark(chrome),
    "open-bookmark": () => openPalette(chrome, "bookmarks"),
    "duplicate-tab": duplicateTabs,
    "discard-tabs": discardTabs,
    "discard-domain-tabs": (context, _granted, tab) =>
      tabs.discardDomain(context, false, tab),
    "discard-domain-and-subdomain-tabs": (context, _granted, tab) =>
      tabs.discardDomain(context, true, tab),
    "pin-tab": (context) =>
      setPinned(context.selected, !context.selected.every((tab) => tab.pinned)),
    "go-incognito": async (context) => {
      const urls = context.selected
        .map((tab) => tab.url)
        .filter((url) => /^https?:/.test(url || ""));
      if (!urls.length) throw commandError("no_web_url");
      await chrome.windows.create({
        url: urls,
        incognito: true,
        focused: true,
        state: "maximized",
      });
    },
    "open-tab-near": (context) => createNewTab(context, "near"),
    "add-tab-to-current-group": (context) => createNewTab(context, "group"),
    "open-tab-at-end": (context) => createNewTab(context, "end"),
    "move-tabs-left": (context) => moveSide(context, -1),
    "move-tabs-right": (context) => moveSide(context, 1),
    "move-tabs-to-front": (context) => moveEdge(context, false),
    "move-tabs-to-back": (context) => moveEdge(context, true),
    "move-tab-desktop-left": (context, _granted, tab) =>
      moveTabToDesktop(chrome, context, "left", tab),
    "move-tab-desktop-right": (context, _granted, tab) =>
      moveTabToDesktop(chrome, context, "right", tab),
    "switch-windows": (context) => cycleWindows(context, false),
    "move-tabs-to-window": (context) => cycleWindows(context, true),
    "toggle-collapse-groups": async (context) => {
      const groups = await chrome.tabGroups.query({
        windowId: context.window.id,
      });
      if (!groups.length) throw commandError("no_group");
      const collapsed = !groups.every((group) => group.collapsed);
      for (const group of groups)
        await chrome.tabGroups.update(group.id, { collapsed });
    },
    "switch-to-last-tab": switchToLastTab,
    "walk-recent-tabs": (context) => walkRecentTabs(context, 1),
    "walk-recent-tabs-forward": (context) => walkRecentTabs(context, -1),
    "copy-full-page-screenshot": fullPageHandler(),
    "copy-full-page-fast": fullPageHandler("fast"),
    "copy-full-page-scroll": fullPageHandler("scroll"),
    "toggle-site-dark": toggleSiteDark,
    "oryx-macro": editOryx(chrome),
    "page-images": createPageImages(chrome),
    "copy-url": clipboard.copyUrls,
    [COPY_PAGE_MARKDOWN]: createPageMarkdown(chrome, offscreen),
    "copy-screenshot": clipboard.copyScreenshot,
    "copy-screenshot-plain": clipboard.copyPlainScreenshot,
    [CHATGPT_ATTACHMENT_COMMAND]: chatgptScreenshot.screenshot,
    [chatgptMarkdownCommands.copy]: chatgptMarkdown.copy,
    [chatgptMarkdownCommands.download]: chatgptMarkdown.download,
    "open-mods-settings": async ({ window }) => {
      if (window.incognito) throw commandError("no_window");
      await chrome.tabs.create({
        windowId: window.id,
        url: chrome.runtime.getURL("options.html"),
      });
    },
    "open-chrome-settings": async ({ window }) => {
      await chrome.tabs.create({
        windowId: window.id,
        url: "chrome://settings/",
      });
    },
    "sort-tabs": async ({ window }) => {
      if (window.incognito) throw commandError("no_window");
      await chrome.tabs.create({
        windowId: window.id,
        url: chrome.runtime.getURL("options.html#Sort%20Tabs"),
      });
    },
    "move-all-groups": moveAllGroups,
    "go-home": async (context) => {
      if (!context.active?.url || !/^https?:/.test(context.active.url))
        throw commandError("no_web_url");
      await chrome.tabs.update(context.active.id, {
        url: new URL(context.active.url).origin + "/",
      });
    },
    "cycle-tab-groups": cycleGroups,
    "playback-slower": playbackCommand(playbackCommands["playback-slower"]),
    "playback-faster": playbackCommand(playbackCommands["playback-faster"]),
    "playback-rewind": playbackCommand(playbackCommands["playback-rewind"]),
    "playback-advance": playbackCommand(playbackCommands["playback-advance"]),
    "playback-reset": playbackCommand(playbackCommands["playback-reset"]),
    "playback-preferred": playbackCommand(
      playbackCommands["playback-preferred"],
    ),
    "toggle-tab-mono": ({ active }, _granted, source) => {
      if (
        !active ||
        active.id !== (source?.id ?? active.id) ||
        active.pendingUrl
      )
        throw commandError("invalid_target");
      return mono.toggle(active.id);
    },
    "mute-all-tabs": muteAllTabs,
    "pause-all-tabs": pauseAllTabs,
  };

  // Keep a full snapshot for positional, group and split-view operations.
  // Re-read the active tab at execution time, including for queued key repeats.
  const tabScopes: Partial<
    Record<CommandId, "window" | "active" | "selected">
  > = {
    "switch-to-last-tab": "active",
    "walk-recent-tabs": "active",
    "walk-recent-tabs-forward": "active",
    "page-scripts": "active",
    "profile-current-tab": "active",
    "instant-bookmark": "active",
    "discard-domain-tabs": "active",
    "discard-domain-and-subdomain-tabs": "active",
    "move-tab-desktop-left": "active",
    "move-tab-desktop-right": "active",
    "go-home": "active",
    "toggle-tab-mono": "active",
    "toggle-site-dark": "active",
    "oryx-macro": "active",
    "page-images": "active",
    "copy-full-page-screenshot": "active",
    "copy-full-page-fast": "active",
    "copy-full-page-scroll": "active",
    [chatgptMarkdownCommands.copy]: "active",
    [chatgptMarkdownCommands.download]: "active",
    "playback-slower": "active",
    "playback-faster": "active",
    "playback-rewind": "active",
    "playback-advance": "active",
    "playback-reset": "active",
    "playback-preferred": "active",
    "pin-tab": "selected",
    "go-incognito": "selected",
    "duplicate-tab": "selected",
    "discard-tabs": "selected",
    "move-tabs-to-window": "selected",
    "switch-windows": "window",
    "toggle-collapse-groups": "window",
    "mute-all-tabs": "window",
    "pause-all-tabs": "window",
    "open-mods-settings": "window",
    "open-chrome-settings": "window",
    "sort-tabs": "window",
    "open-performance": "window",
    "repair-site-style": "window",
    "open-assistant": "window",
    "toggle-side-panel": "window",
    "routine-1": "active",
    "routine-2": "active",
    "routine-3": "active",
    "open-palette": "window",
    "save-bookmark": "window",
    "open-bookmark": "window",
  };

  const registry = actionRegistry(handlers);
  async function runCommand(
    command: string,
    granted?: boolean,
    invokedTab?: chrome.tabs.Tab,
    assistantContext?: CommandContext,
    destination?: { tabId: number; placement: BookmarkPlacement },
  ) {
    if (!Object.hasOwn(handlers, command))
      throw commandError("unknown_command");
    async function disabled() {
      return (
        command !== "open-palette" &&
        (await readPreferences()).disabled.includes(actionSection(command))
      );
    }
    if (!assistantContext && (await disabled()))
      throw commandError("action_failed");
    const mute = command === "mute-all-tabs";
    const context =
      assistantContext ??
      (await commandContext(
        !mute && command !== COPY_PAGE_MARKDOWN,
        destination ? "active" : tabScopes[command as CommandId],
      ));
    try {
      if (assistantContext && (await disabled()))
        throw commandError("action_disabled");
      if (
        mute &&
        invokedTab &&
        invokedTab.incognito !== context.window.incognito
      )
        throw commandError("invalid_target");
      // Copying, pinning, and other commands that leave the selected tab alone do
      // not reset a walk. Last-active switching deliberately starts a fresh switch.
      if (command === "switch-to-last-tab")
        await enqueueHistory(() => finishTabWalk());
      if (!["move-tabs-to-front", "move-tabs-to-back"].includes(command))
        await chrome.storage.session.remove("lastAction");
      if (destination) {
        const tab = context.active;
        if (
          !tab ||
          tab.id !== destination.tabId ||
          (context.window.incognito &&
            ["sort-tabs", "open-performance", "open-mods-settings"].includes(
              command,
            ))
        )
          throw commandError("invalid_target");
        let url: string;
        switch (command) {
          case "open-mods-settings":
            url = chrome.runtime.getURL("options.html");
            break;
          case "open-chrome-settings":
            url = "chrome://settings/";
            break;
          case "sort-tabs":
            url = chrome.runtime.getURL("options.html#Sort%20Tabs");
            break;
          case "open-performance":
            url = chrome.runtime.getURL(PERFORMANCE_PAGE);
            break;
          case "go-home":
            if (!/^https?:/.test(tab.url)) throw commandError("no_web_url");
            url = new URL(tab.url).origin + "/";
            break;
          default:
            throw commandError("invalid_target");
        }
        await openDestination(chrome.tabs, tab, url, destination.placement);
      } else await registry.execute(command, context, granted, invokedTab);
      await clearError();
      if (!context.window.incognito) {
        const record = log({
          action: command,
          level: "info",
          ...(assistantContext ? { source: "assistant" } : {}),
        });
        if (assistantContext || command === CHATGPT_ATTACHMENT_COMMAND)
          await record;
      }
    } catch (error) {
      if (!context.window.incognito && invokedTab?.incognito !== true)
        await log({
          action: command,
          level: "error",
          code: commandErrorCode(error),
          ...(assistantContext ? { source: "assistant" } : {}),
        });
      throw error;
    }
  }
  function register() {
    tabs.register();
    // Native Ctrl+T and the tab strip bypass the Mods command handlers.
    if (customNewTab) {
      scope.listen(chrome.tabs.onCreated, tabs.trackNewTab);
      scope.listen(chrome.tabs.onUpdated, (id, change, tab) => {
        if (change.status === "complete")
          void tabs
            .finishNewTab(
              id,
              tab,
              async () => !(await readPreferences()).disabled.includes("Tabs"),
            )
            .catch(() => {});
      });
    }
    scope.listen(chrome.tabs.onRemoved, (id) => {
      tabs.forgetNewTab(id);
      void chrome.storage.session
        .remove([`mods.launcher.${id}`, pageScriptsHandoffKey(id)])
        .catch(() => {});
    });

    scope.listen(chrome.runtime.onStartup, () => {
      void readPreferences()
        .then(({ disabled }) =>
          disabled.includes("Routines") ? undefined : refreshPublisher(),
        )
        .catch(() => {});
    });
    scope.listen(chrome.commands.onCommand, (browserId, tab) => {
      const command = internalCommandId(browserId);
      if (command.startsWith("chat-history-") && tab) {
        if (!tab.incognito)
          void historyCommand(command, tab.windowId, tab, searchHistory).catch(
            (error: unknown) => reportError(command, error).catch(() => {}),
          );
        return;
      }
      if (command === "repair-site-style" && tab) {
        if (!tab.incognito)
          void openStyleRepair({ windowId: tab.windowId }).catch(
            (error: unknown) => reportError(command, error).catch(() => {}),
          );
        return;
      }
      if (
        (command === "open-assistant" || command === "toggle-side-panel") &&
        tab
      ) {
        if (!tab.incognito)
          void toggleModsSidebar(
            chrome,
            { windowId: tab.windowId },
            command === "open-assistant",
          ).catch((error: unknown) =>
            reportError(command, error).catch(() => {}),
          );
        return;
      }
      const capture =
        sourceSensitiveCommands.includes(command) && !tab
          ? captureDiscardSource()
          : undefined;
      // Request in the user gesture, before awaiting context or the command queue.
      const permission =
        command === "pause-all-tabs"
          ? chrome.permissions
              .request({ origins: MEDIA_ORIGINS })
              .catch(() => false)
          : Promise.resolve(undefined);
      enqueueCommand(async () => {
        const source = capture ? await capture : tab;
        if (capture && !source) throw commandError("no_tab");
        await runCommand(command, await permission, source);
      }).catch((error: unknown) => reportError(command, error).catch(() => {}));
    });

    scope.listen(chrome.runtime.onMessage, (raw: unknown, sender, respond) => {
      if (
        raw &&
        typeof raw === "object" &&
        "type" in raw &&
        raw.type === "mods.launcher.authorize"
      ) {
        if (sender.id !== chrome.runtime.id) return false;
        void authorizeLauncher(sender).then((ok) => {
          respond({ ok });
        });
        return true;
      }
      if (
        raw &&
        typeof raw === "object" &&
        "type" in raw &&
        raw.type === "mods.tabs.interacted"
      ) {
        if (
          sender.id === chrome.runtime.id &&
          sender.frameId === 0 &&
          sender.tab?.id !== undefined &&
          "step" in raw &&
          typeof raw.step === "number" &&
          Number.isSafeInteger(raw.step)
        )
          void tabs.commitInteraction(sender.tab.id, raw.step).catch(() => {});
        return false;
      }
      const message = parseWorkerMessage(raw);
      if (!message) return false;
      if (
        sender.id !== chrome.runtime.id ||
        !sender.url?.startsWith(chrome.runtime.getURL(""))
      )
        return;
      if (message.type === "assistant-command") {
        // This route is exclusive to the native panel. Its per-turn scope
        // and approvals live there. The worker revalidates the approved tab.
        enqueueCommand(async () => {
          const access = assistantCommandAccess(message.command);
          if (
            !access ||
            access === "native" ||
            (access !== "tab" && message.mode !== "all") ||
            !(await isAssistantPanel(sender))
          )
            throw commandError("invalid_target");
          const [window, candidates] = await Promise.all([
            chrome.windows.get(message.windowId),
            chrome.tabs.query({ windowId: message.windowId }),
          ]);
          const tab = candidates.find(({ id }) => id === message.tabId);
          const address = URL.parse(message.url);
          if (
            window.type !== "normal" ||
            window.incognito ||
            !tab?.active ||
            tab.incognito ||
            tab.pendingUrl ||
            tab.url !== message.url ||
            !address ||
            !["http:", "https:"].includes(address.protocol) ||
            ["chromewebstore.google.com", "chrome.google.com"].includes(
              address.hostname,
            ) ||
            address.username ||
            address.password
          )
            throw commandError("invalid_target");
          const granted =
            message.command === "pause-all-tabs"
              ? await chrome.permissions.contains({ origins: MEDIA_ORIGINS })
              : undefined;
          await runCommand(message.command, granted, tab, {
            window,
            active: tab,
            selected: [tab],
            tabs: candidates.sort((a, b) => a.index - b.index),
          });
          respond({ ok: true });
        }).catch((error: unknown) => {
          respond({ ok: false, code: commandErrorCode(error) });
        });
        return true;
      }
      const isLauncher = sender.url.startsWith(
        chrome.runtime.getURL("launcher.html"),
      );
      if (
        message.type === "run-command" &&
        (message.command === chatgptMarkdownCommands.copy ||
          message.command === chatgptMarkdownCommands.download ||
          message.command === COPY_PAGE_MARKDOWN ||
          message.command === "toggle-site-dark" ||
          message.command === "oryx-macro" ||
          message.command === "page-images" ||
          message.command === "page-scripts") &&
        !isLauncher &&
        sender.url !== chrome.runtime.getURL("popup.html")
      )
        return false;
      if (message.type === "routine") {
        void authorizeLauncher(sender)
          .then((allowed) => {
            if (!allowed) throw commandError("invalid_target");
            return routines.dispatch(message, sender, isLauncher);
          })
          .then(respond)
          .catch(() => {
            respond({ ok: false, code: "routine_setup" });
          });
        return true;
      }
      if (
        message.type === "run-command" &&
        message.command.startsWith("routine-") &&
        !isLauncher &&
        sender.url !== chrome.runtime.getURL("popup.html")
      )
        return false;
      if (message.type === "youtube-bookmark") {
        if (!isLauncher && sender.url !== chrome.runtime.getURL("popup.html"))
          return false;
        const save = youtubeQueue.then(async () => {
          if (
            !(await authorizeLauncher(sender)) ||
            (isLauncher && sender.tab?.id !== message.request.source.id) ||
            (await readPreferences()).disabled.includes("Bookmarks")
          )
            throw commandError("invalid_target");
          const window = await resolveWindow();
          if (window.incognito || sender.tab?.incognito)
            throw commandError("invalid_target");
          return performYouTubeBookmark(chrome, message.request, window.id);
        });
        youtubeQueue = save
          .then(respond, (failure: unknown) => {
            respond({
              error:
                failure instanceof Error && failure.name === "Error"
                  ? failure.message
                  : "Couldn’t reach YouTube.",
            });
          })
          .catch(() => {});
        return true;
      }
      const commandSource =
        message.type === "run-command" &&
        sourceSensitiveCommands.includes(message.command)
          ? isLauncher
            ? Promise.resolve(sender.tab)
            : captureDiscardSource()
          : undefined;
      let regularWindow = false;
      enqueueCommand(async () => {
        if (!(await authorizeLauncher(sender)))
          throw commandError("invalid_target");
        if (sender.tab && isLauncher) {
          const [window, tab] = await Promise.all([
            resolveWindow(),
            sender.tab.id === undefined
              ? undefined
              : chrome.tabs.get(sender.tab.id),
          ]);
          if (
            !tab?.active ||
            tab.windowId !== window.id ||
            tab.incognito !== window.incognito
          )
            throw commandError("invalid_target");
        }
        if (message.type === "site-action") {
          if (
            isLauncher
              ? sender.tab?.id !== message.request.id
              : sender.url !== chrome.runtime.getURL("popup.html")
          )
            throw commandError("invalid_target");
          if (
            (await readPreferences()).disabled.includes(
              siteGroup(message.request.action),
            )
          )
            throw commandError("action_disabled");
          await changeSite(
            await commandContext(true, "active"),
            message.request,
          );
          respond({ ok: true });
          return;
        }
        if (message.type === "bookmark") {
          if (
            !isLauncher &&
            sender.url?.split(/[?#]/, 1)[0] !==
              chrome.runtime.getURL("popup.html")
          )
            throw commandError("invalid_target");
          if (isLauncher && sender.tab?.id !== message.request.source.id)
            throw commandError("invalid_target");
          if ((await readPreferences()).disabled.includes("Bookmarks"))
            throw commandError("action_failed");
          const window = await resolveWindow();
          regularWindow = !window.incognito && sender.tab?.incognito !== true;
          await performBookmark(
            chrome,
            message.request,
            sender,
            window.id,
            (text) => clipboard.offscreen("copy-url", { text }),
          );
          if (regularWindow) await log({ action: "bookmark", level: "info" });
          await clearError().catch(() => {});
          respond({ ok: true });
          return;
        }
        if (message.type === "discard-tabs") {
          const page = sender.url?.split(/[?#]/, 1)[0];
          const plan = message.plan;
          let incognito: boolean;
          if (
            page === chrome.runtime.getURL("popup.html") &&
            plan.popupSource
          ) {
            const source = plan.popupSource;
            const current = await captureDiscardSource();
            if (
              !current ||
              current.id !== source.id ||
              current.windowId !== source.windowId ||
              current.url !== source.url ||
              current.pendingUrl ||
              plan.includeActive !== (source.scope === "current") ||
              plan.includePinned ||
              plan.includeAudible ||
              plan.sourceTabId !== source.id ||
              !plan.tabs.every((tab) => matchesPopupDiscardScope(tab, source))
            )
              throw commandError("invalid_target");
            incognito = current.incognito;
          } else if (
            page === chrome.runtime.getURL("options.html") &&
            sender.tab &&
            !plan.popupSource
          ) {
            incognito = sender.tab.incognito;
          } else throw commandError("invalid_target");
          if ((await readPreferences()).disabled.includes("Tabs"))
            throw commandError("action_failed");
          regularWindow = !incognito;
          const result = await tabs.discardBatch(plan, incognito);
          respond({ ok: true, result });
          return;
        }
        if (message.type === "try-centered-palette") {
          if (sender.url !== chrome.runtime.getURL("popup.html"))
            throw commandError("invalid_target");
          respond({ ok: await tryCenteredPalette(chrome, message.scope) });
          return;
        }
        if (message.type === "saved-group") {
          if (!isLauncher && sender.url !== chrome.runtime.getURL("popup.html"))
            throw commandError("invalid_target");
          const window = await resolveWindow();
          if (window.incognito || sender.tab?.incognito)
            throw commandError("invalid_target");
          if ((await readPreferences()).disabled.includes("Tabs"))
            throw commandError("action_failed");
          respond(
            await savedGroupAction(chrome, openTab, window.id, message.request),
          );
          return;
        }
        if (message.type === "tab-group-action") {
          if (
            !isLauncher &&
            sender.url?.split(/[?#]/, 1)[0] !==
              chrome.runtime.getURL("popup.html")
          )
            throw commandError("invalid_target");
          if ((await readPreferences()).disabled.includes("Tabs"))
            throw commandError("action_failed");
          const { window } = await commandContext(true, "window");
          if (sender.tab && sender.tab.incognito !== window.incognito)
            throw commandError("invalid_target");
          regularWindow = !window.incognito;
          await actOnGroup(
            chrome,
            message.groupId,
            message.windowId,
            message.action,
            window.incognito,
          );
          respond({ ok: true });
          return;
        }
        if (message.type === "run-command") {
          const granted =
            message.command === "pause-all-tabs"
              ? await chrome.permissions.contains({ origins: MEDIA_ORIGINS })
              : undefined;
          const source = commandSource
            ? await commandSource
            : message.command === "mute-all-tabs"
              ? sender.tab
              : undefined;
          if (commandSource && !source) throw commandError("no_tab");
          if (
            message.destination &&
            !isLauncher &&
            sender.url?.split(/[?#]/, 1)[0] !==
              chrome.runtime.getURL("popup.html")
          )
            throw commandError("invalid_target");
          await runCommand(
            message.command,
            granted,
            source,
            undefined,
            message.destination,
          );
        } else {
          const context = await commandContext(true, "window");
          const tab = await chrome.tabs.get(message.tabId);
          const window = await chrome.windows.get(tab.windowId);
          if (
            window.type !== "normal" ||
            window.incognito !== context.window.incognito
          )
            throw commandError("invalid_target");
          regularWindow = !window.incognito && sender.tab?.incognito !== true;
          if (message.type === "focus-tab") {
            if (tab.groupId !== NONE)
              await chrome.tabGroups.update(tab.groupId, { collapsed: false });
            if (!window.focused)
              await chrome.windows.update(tab.windowId, { focused: true });
            await chrome.tabs.update(tab.id, { active: true });
          } else if (message.type === "pause-tab") {
            if (
              sender.url?.split(/[?#]/, 1)[0] !==
                chrome.runtime.getURL("popup.html") ||
              !/^https?:/.test(tab.url) ||
              tab.discarded ||
              tab.pendingUrl ||
              !(await chrome.permissions.contains({
                origins: MEDIA_ORIGINS,
              })) ||
              (await readPreferences()).disabled.includes("Media")
            )
              throw commandError("invalid_target");
            await pauseTab(tab.id);
          } else
            await chrome.tabs.update(tab.id, { muted: !tab.mutedInfo?.muted });
          await clearError();
        }
        respond({ ok: true });
      }).catch(async (error: unknown) => {
        if (regularWindow)
          await log({
            action: message.type,
            level: "error",
            code: commandErrorCode(error),
          });
        await reportError(
          message.type === "run-command" ? message.command : message.type,
          error,
        ).catch(() => {});
        respond({ ok: false, code: commandErrorCode(error) });
      });
      return true;
    });
    fullPage.register(scope);
    feedback.register(scope);
    mono.register();
    registerRulesMenu();
    registerRootDomain(offscreen, reportError);
    performance.register(scope);
    registerPageAlertActions(scope, chrome, performance.open);
    chatgptScreenshot.register(scope);
  }
  return {
    ...tabs,
    dispose: () => {
      routines.dispose();
      scope.dispose();
      feedback.dispose();
      fullPage.dispose();
      tabs.dispose();
    },
    register,
    offscreen,
    resolveWindow,
    handlers,
    enqueueCommand,
    runCommand,
    recordFeatureOutcome,
    reportError,
    getCommandQueue: () => commandQueue,
  };
}
