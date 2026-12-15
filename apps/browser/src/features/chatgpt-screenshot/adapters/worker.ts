import { settingChanges } from "../../../platform/storage/settings-profiles";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type { listenerScope } from "../../../platform/chrome/listeners";
import type { CommandHandler, Tab } from "../../../contracts/browser";
import {
  CHATGPT_ORIGIN,
  CHATGPT_ORIGINS,
  conversationId,
  chatgptActivityProbeKey,
  type ChatgptScreenshotSettings,
} from "../../../contracts/chatgpt-screenshot";
import { commandError } from "../../../core/actions/errors";
import type { createClipboard } from "../../clipboard/public";
import {
  activityKey,
  canAttach,
  terminalSelected,
  terminalKey,
  desktopKey,
  desktopSelected,
  enabledKey,
  scopeKey,
} from "./access";
import { desktopCommand, desktopPermission } from "./desktop";

const scriptId = "browser-mods-chatgpt-screenshot";
const script = "chatgpt-screenshot.js";
const disabledFeaturesKey = "mods.ui.v1.disabled";
const maxRecords = 64;

type ChatTarget = {
  tab: number;
  conversation: string;
  at: number;
  incognito: boolean;
};

type Activity = ChatTarget & { document: string };
type KeyboardTarget = ChatTarget & { keyboard: true };
type NativeTarget = { kind: "desktop" | "terminal"; at: number; key?: string };

function isActivity(value: unknown): value is Activity {
  return (
    !!value &&
    typeof value === "object" &&
    "tab" in value &&
    typeof value.tab === "number" &&
    Number.isSafeInteger(value.tab) &&
    "conversation" in value &&
    typeof value.conversation === "string" &&
    "document" in value &&
    typeof value.document === "string" &&
    "at" in value &&
    typeof value.at === "number" &&
    Number.isSafeInteger(value.at) &&
    "incognito" in value &&
    typeof value.incognito === "boolean"
  );
}

type Clipboard = Pick<
  ReturnType<typeof createClipboard>,
  "takeScreenshot" | "copyImage" | "prepareImage"
>;

export function createChatgptScreenshot(
  chrome: BrowserPort,
  clipboard: Clipboard,
  settings: () => Promise<ChatgptScreenshotSettings & { disabled: string[] }>,
  logBrowserError: (code: string) => Promise<void>,
) {
  let queue = Promise.resolve();
  function enqueue(task: () => Promise<void>) {
    queue = queue.then(task).catch(() => {});
  }

  async function reconcile(inject = false) {
    const enabled =
      (await canAttach()) && !(await settings()).disabled.includes("Clipboard");
    const [registered] = await chrome.scripting.getRegisteredContentScripts({
      ids: [scriptId],
    });
    const store = await chrome.storage.local.get(scopeKey);
    if (store[scopeKey] !== enabled)
      await chrome.storage.local.set({ [scopeKey]: enabled });
    if (!enabled) {
      if (registered)
        await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
      await chrome.storage.session.remove(activityKey);
      return;
    }
    if (!registered)
      await chrome.scripting.registerContentScripts([
        { id: scriptId, js: [script], matches: CHATGPT_ORIGINS },
      ]);
    if (!registered || inject) {
      const tabs = await chrome.tabs.query({
        url: CHATGPT_ORIGINS,
        windowType: "normal",
      });
      for (let offset = 0; offset < tabs.length; offset += 8)
        await Promise.allSettled(
          tabs
            .slice(offset, offset + 8)
            .filter((tab) => !tab.discarded && !tab.frozen)
            .map((tab) =>
              chrome.scripting.executeScript({
                target: { tabId: tab.id },
                files: [script],
              }),
            ),
        );
    }
  }

  async function readActivities() {
    const value: unknown = (await chrome.storage.session.get(activityKey))[
      activityKey
    ];
    return Array.isArray(value) ? value.filter(isActivity) : [];
  }

  async function saveActivity(entry: Activity) {
    const scope: unknown = (await chrome.storage.local.get(scopeKey))[scopeKey];
    if (scope !== true) return;
    const records = await readActivities();
    if (
      records.some(
        (record) => record.tab === entry.tab && record.at >= entry.at,
      )
    )
      return;
    await chrome.storage.session.set({
      [activityKey]: [
        entry,
        ...records.filter((record) => record.tab !== entry.tab),
      ]
        .sort((a, b) => b.at - a.at)
        .slice(0, maxRecords),
    });
  }

  async function reconcileDesktop(selectionChanged = false) {
    const selected = await desktopSelected();
    if (!selected && !selectionChanged) return;
    if (!(await chrome.permissions.contains(desktopPermission))) return;
    const enabled =
      selected && !(await settings()).disabled.includes("Clipboard");
    await desktopCommand({
      action: enabled ? "chatgpt-track" : "chatgpt-untrack",
    });
  }

  async function reconcileTerminal(selectionChanged = false) {
    const selected = await terminalSelected();
    if (!selected && !selectionChanged) return;
    if (!(await chrome.permissions.contains(desktopPermission))) return;
    const enabled =
      selected && !(await settings()).disabled.includes("Clipboard");
    await desktopCommand({
      action: enabled ? "terminal-track" : "terminal-untrack",
    });
  }

  function register(scope: ReturnType<typeof listenerScope>) {
    scope.listen(chrome.runtime.onInstalled, () => {
      enqueue(() => reconcile(true));
      enqueue(reconcileDesktop);
      enqueue(reconcileTerminal);
    });
    scope.listen(chrome.runtime.onStartup, () => {
      enqueue(reconcile);
      enqueue(reconcileDesktop);
      enqueue(reconcileTerminal);
    });
    scope.listen(chrome.permissions.onAdded, ({ permissions }) => {
      enqueue(reconcile);
      if (permissions?.includes("nativeMessaging")) {
        enqueue(reconcileDesktop);
        enqueue(reconcileTerminal);
      }
    });
    scope.listen(chrome.permissions.onRemoved, () => {
      enqueue(reconcile);
    });
    scope.listen(chrome.storage.onChanged, (changes, area) => {
      const changedFeatures =
        disabledFeaturesKey in settingChanges(changes, area, "sync");
      if ((area === "local" && enabledKey in changes) || changedFeatures)
        enqueue(reconcile);
      if (area === "local" && desktopKey in changes)
        enqueue(() => reconcileDesktop(true));
      if (area === "local" && terminalKey in changes)
        enqueue(() => reconcileTerminal(true));
      if (changedFeatures) {
        enqueue(reconcileDesktop);
        enqueue(reconcileTerminal);
      }
    });
    scope.listen(chrome.runtime.onMessage, (raw: unknown, sender) => {
      if (
        !raw ||
        typeof raw !== "object" ||
        !("type" in raw) ||
        raw.type !== "mods.chatgpt.activity" ||
        sender.id !== chrome.runtime.id ||
        sender.origin !== CHATGPT_ORIGIN ||
        sender.frameId !== 0 ||
        sender.tab?.id === undefined ||
        !sender.documentId ||
        !("conversation" in raw) ||
        typeof raw.conversation !== "string" ||
        !("at" in raw) ||
        typeof raw.at !== "number" ||
        !Number.isSafeInteger(raw.at) ||
        raw.at > Date.now() ||
        raw.at < Date.now() - 10000
      )
        return false;
      const entry = {
        tab: sender.tab.id,
        conversation: raw.conversation,
        document: sender.documentId,
        at: raw.at,
        incognito: sender.tab.incognito,
      };
      const changedRoute =
        conversationId(sender.url ?? "") !== entry.conversation;
      enqueue(async () => {
        // Chrome can keep the original document URL in MessageSender after
        // ChatGPT navigates with the History API.
        if (changedRoute) {
          const tab = await chrome.tabs.get(entry.tab);
          if (
            tab.pendingUrl ||
            tab.incognito !== entry.incognito ||
            conversationId(tab.url) !== entry.conversation
          )
            return;
        }
        await saveActivity(entry);
      });
      return false;
    });
  }

  async function probeBrowserActivity(
    tab: Tab,
    conversation: string,
    now: number,
    cutoff: number,
  ) {
    const read = chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [chatgptActivityProbeKey, conversation],
      func: (key: string, conversation: string) => {
        const probeKey = Symbol.for(key);
        const local = window as unknown as {
          [probeKey]?: (id: string) => number | "no_composer" | null;
        };
        const probe = local[probeKey];
        return probe ? probe(conversation) : "no_script";
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frames = await Promise.race([
      read,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
          resolve(undefined);
        }, 750);
      }),
    ]).finally(() => {
      clearTimeout(timer);
    });
    const frame = frames?.[0];
    const at: unknown = frame?.result;
    if (!frame || at === "no_script")
      return { detail: "chatgpt_browser_no_script" } as const;
    if (at === "no_composer")
      return { detail: "chatgpt_browser_no_composer" } as const;
    if (
      typeof at !== "number" ||
      !Number.isSafeInteger(at) ||
      !frame.documentId
    )
      return { detail: "chatgpt_browser_no_activity" } as const;
    if (at > now || at < cutoff)
      return { detail: "chatgpt_browser_activity_old" } as const;
    return {
      current: {
        tab: tab.id,
        conversation,
        document: frame.documentId,
        at,
        incognito: tab.incognito,
      },
    };
  }

  async function destination(
    incognito: boolean,
    now: number,
    seconds: number,
    copyToClipboard: boolean,
  ) {
    await queue;
    if (!(await canAttach())) return { error: "chatgpt_access" } as const;
    const cutoff = now - seconds * 1000;
    const records = (await readActivities()).filter(
      (entry) => entry.incognito === incognito,
    );
    const candidates = (
      await chrome.tabs.query({
        url: CHATGPT_ORIGINS,
        windowType: "normal",
      })
    ).flatMap((tab) => {
      const conversation = conversationId(tab.url);
      return tab.incognito === incognito && conversation
        ? [{ tab, conversation }]
        : [];
    });
    const available = candidates.filter(
      ({ tab }) => !tab.pendingUrl && !tab.discarded && !tab.frozen,
    );
    const current = records.find(
      (entry) =>
        entry.at <= now &&
        entry.at >= cutoff &&
        available.some(
          ({ tab, conversation }) =>
            tab.id === entry.tab && conversation === entry.conversation,
        ),
    );
    available.sort((a, b) => b.tab.lastAccessed - a.tab.lastAccessed);
    const latest = available[0];
    if (!latest)
      return {
        error: "chatgpt_recent",
        detail: candidates.length
          ? "chatgpt_browser_tab_unavailable"
          : "chatgpt_browser_no_chat",
      } as const;

    if (
      !incognito &&
      copyToClipboard &&
      (await chrome.runtime.getPlatformInfo()).os === "linux" &&
      (await chrome.permissions.contains(desktopPermission)) &&
      (await desktopCommand({ action: "chatgpt-web-status" })).ok
    ) {
      const current: KeyboardTarget[] = available
        .filter(
          ({ tab }) => tab.lastAccessed >= cutoff && tab.lastAccessed <= now,
        )
        .slice(0, maxRecords)
        .map(({ tab, conversation }) => ({
          keyboard: true,
          at: tab.lastAccessed,
          tab: tab.id,
          conversation,
          incognito,
        }));
      if (current.length) return { current };
      return {
        error: "chatgpt_recent",
        detail: "chatgpt_browser_activity_old",
      } as const;
    }

    // The content-side record can be fresher than the worker's throttled
    // snapshot. Check the latest accessed tab and the cached winner in parallel.
    const cachedTab =
      current && available.find(({ tab }) => tab.id === current.tab);
    const probeTargets =
      cachedTab && cachedTab.tab.id !== latest.tab.id
        ? [latest, cachedTab]
        : [latest];
    const probes = await Promise.all(
      probeTargets.map(({ tab, conversation }) =>
        probeBrowserActivity(tab, conversation, now, cutoff).catch(
          () => ({ detail: "chatgpt_browser_no_script" }) as const,
        ),
      ),
    );
    const confirmed = probes.flatMap((probed) =>
      "current" in probed ? [probed.current] : [],
    );
    if (confirmed.length) {
      const seen = new Set(confirmed.map((entry) => entry.tab));
      return {
        current: [
          ...confirmed,
          ...records.filter(
            (entry) =>
              entry.at >= cutoff &&
              entry.at <= now &&
              !seen.has(entry.tab) &&
              available.some(
                ({ tab, conversation }) =>
                  tab.id === entry.tab && conversation === entry.conversation,
              ),
          ),
        ],
      };
    }
    const failure = probes[0];
    return {
      error: "chatgpt_recent",
      detail:
        failure && "detail" in failure
          ? failure.detail
          : "chatgpt_browser_no_activity",
    } as const;
  }

  async function recheck(target: ChatTarget) {
    const tab = await chrome.tabs.get(target.tab);
    if (
      tab.incognito !== target.incognito ||
      tab.pendingUrl ||
      tab.discarded ||
      tab.frozen ||
      conversationId(tab.url) !== target.conversation
    )
      throw Error("The ChatGPT tab changed.");
    const window = await chrome.windows.get(tab.windowId);
    if (window.type !== "normal" || window.incognito !== target.incognito)
      throw Error("The ChatGPT window changed.");
    return tab;
  }

  async function attachToChat(target: Activity, dataUrl: string) {
    if (!(await canAttach())) return false;
    await recheck(target);
    const expiresAt = Date.now() + 8000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result: unknown = await Promise.race([
        chrome.tabs.sendMessage(
          target.tab,
          {
            type: "mods.chatgpt.attach",
            conversation: target.conversation,
            dataUrl,
            expiresAt,
          },
          { documentId: target.document },
        ),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => {
            resolve(false);
          }, 8000);
        }),
      ]);
      return result === true;
    } finally {
      clearTimeout(timer);
    }
  }

  async function revealChat(target: ChatTarget) {
    const tab = await recheck(target);
    if (tab.groupId >= 0)
      await chrome.tabGroups.update(tab.groupId, { collapsed: false });
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }

  async function pasteWithKeyboard(
    target: KeyboardTarget,
    sourceWindow: number,
  ) {
    if (
      !(await canAttach()) ||
      !(await chrome.permissions.contains(desktopPermission))
    )
      return "unavailable" as const;
    if (!(await chrome.windows.get(sourceWindow)).focused)
      return "unavailable" as const;
    await revealChat(target);
    const focus = await desktopCommand({ action: "chatgpt-web-focus" });
    if (!focus.ok || !focus.window) return "unavailable" as const;

    const tab = await recheck(target);
    if (!tab.active || !(await chrome.windows.get(tab.windowId)).focused)
      return "unavailable" as const;
    const expected = new URL(tab.url);
    const ticket = crypto.randomUUID();
    const [armed] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [expected.origin, expected.pathname, ticket],
      func: (origin: string, pathname: string, ticket: string) => {
        if (
          location.origin !== origin ||
          location.pathname !== pathname ||
          document.visibilityState !== "visible" ||
          !document.hasFocus()
        )
          return false;
        const state = window as unknown as {
          [key: symbol]: Promise<boolean> | undefined;
        };
        const key = Symbol.for("browser-mods-web-paste:" + ticket);
        state[key] = new Promise<boolean>((resolve) => {
          const controller = new AbortController();
          const timer = setTimeout(() => {
            controller.abort();
            resolve(false);
          }, 1800);
          document.addEventListener(
            "paste",
            (event) => {
              if (!event.isTrusted) return;
              controller.abort();
              clearTimeout(timer);
              resolve(
                document.hasFocus() &&
                  location.origin === origin &&
                  location.pathname === pathname &&
                  event.clipboardData?.types.includes("Files") === true &&
                  [...event.clipboardData.files].some(
                    (file) => file.type === "image/png",
                  ),
              );
            },
            { capture: true, signal: controller.signal },
          );
        });
        setTimeout(() => {
          Reflect.deleteProperty(state, key);
        }, 2500);
        return true;
      },
    });
    if (!armed?.result || !armed.documentId) return "unavailable" as const;
    const active = await recheck(target);
    if (
      !active.active ||
      active.windowId !== tab.windowId ||
      active.url !== tab.url
    )
      return "unavailable" as const;
    const result = await desktopCommand({
      action: "chatgpt-web-paste",
      window: focus.window,
      expiresAt: Date.now() + 1000,
    });
    if (!result.ok) return result.retryable ? ("unavailable" as const) : false;
    const [confirmed] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, documentIds: [armed.documentId] },
      args: [ticket],
      func: (ticket: string) => {
        const state = window as unknown as {
          [key: symbol]: Promise<boolean> | undefined;
        };
        return state[Symbol.for("browser-mods-web-paste:" + ticket)] ?? false;
      },
    });
    return confirmed?.result === true;
  }

  async function desktopActivity(
    at: number,
    seconds: number,
    incognito: boolean,
  ) {
    if (incognito || !(await desktopSelected())) return;
    await queue;
    if (!(await chrome.permissions.contains(desktopPermission)))
      return { error: "chatgpt_desktop_access" } as const;
    const list = await desktopCommand({
      action: "chatgpt-desktop-candidates",
      seconds,
    });
    if (list.ok && list.candidates) {
      const targets: NativeTarget[] = list.candidates
        .filter((entry) => entry.at <= at && entry.at >= at - seconds * 1000)
        .map((entry) => ({ kind: "desktop", ...entry }));
      return targets.length
        ? { targets }
        : { error: "chatgpt_desktop_recent" as const };
    }
    const result = await desktopCommand({ action: "chatgpt-recent", seconds });
    if (!result.ok) return { error: result.error };
    if (
      result.at === undefined ||
      result.at > at ||
      result.at < at - seconds * 1000
    )
      return { error: "chatgpt_desktop_recent" } as const;
    const targets: NativeTarget[] = [{ kind: "desktop", at: result.at }];
    return { targets };
  }

  async function terminalActivity(
    at: number,
    seconds: number,
    incognito: boolean,
  ) {
    if (
      incognito ||
      !(await terminalSelected()) ||
      !(await chrome.permissions.contains(desktopPermission))
    )
      return;
    await queue;
    const list = await desktopCommand({
      action: "terminal-candidates",
      seconds,
    });
    const targets: NativeTarget[] = list.ok
      ? (list.candidates ?? [])
          .filter((entry) => entry.at <= at && entry.at >= at - seconds * 1000)
          .map((entry) => ({ kind: "terminal", ...entry }))
      : [];
    return targets;
  }

  const screenshot: CommandHandler = async (context, _granted, invokedTab) => {
    const at = Date.now();
    const prefs = await settings();
    const seconds = prefs.chatgptActivitySeconds;
    const incognito = context.window.incognito;
    const [capture, selected, desktop, terminal] = await Promise.all([
      clipboard.takeScreenshot(context, true, invokedTab),
      destination(incognito, at, seconds, prefs.chatgptCopyClipboard).catch(
        () => ({ error: "chatgpt_uncertain" }) as const,
      ),
      desktopActivity(at, seconds, incognito).catch(
        () => ({ error: "chatgpt_desktop_unavailable" }) as const,
      ),
      terminalActivity(at, seconds, incognito).catch(() => undefined),
    ]);
    const candidates = [
      ...("current" in selected ? selected.current : []),
      ...(desktop && "targets" in desktop ? (desktop.targets ?? []) : []),
      ...(terminal ?? []),
    ].sort((a, b) => b.at - a.at);
    let clipboardReady = false;
    async function ensureClipboard() {
      if (clipboardReady) return;
      try {
        await clipboard.copyImage(capture);
      } catch {
        throw commandError("clipboard_failed");
      }
      clipboardReady = true;
    }

    let target: Activity | undefined;
    for (const candidate of candidates) {
      if (Date.now() - candidate.at > seconds * 1000) continue;
      if ("kind" in candidate) {
        if (
          !(await chrome.permissions.contains(desktopPermission)) ||
          !(await (candidate.kind === "terminal"
            ? terminalSelected()
            : desktopSelected()))
        )
          continue;
        await ensureClipboard();
        if (
          !(await chrome.windows.get(context.window.id).then(
            (window) => window.focused,
            () => false,
          ))
        )
          throw commandError("chatgpt_desktop_source");
        const request = {
          seconds,
          expectedAt: candidate.at,
          expiresAt: Date.now() + 5000,
        };
        const result = candidate.key
          ? await desktopCommand({
              ...request,
              key: candidate.key,
              action:
                candidate.kind === "terminal"
                  ? "terminal-paste"
                  : "chatgpt-desktop-paste",
            })
          : await desktopCommand({ ...request, action: "chatgpt-paste" });
        if (result.ok) return;
        if (result.retryable) continue;
        throw commandError(
          candidate.kind === "terminal"
            ? "terminal_paste_uncertain"
            : result.error,
        );
      }
      if (
        !(await canAttach()) ||
        !(await recheck(candidate).then(
          () => true,
          () => false,
        ))
      )
        continue;
      if ("keyboard" in candidate) {
        await ensureClipboard();
        const result = await pasteWithKeyboard(
          candidate,
          context.window.id,
        ).catch(() => false);
        if (result === "unavailable") continue;
        if (!result) throw commandError("chatgpt_browser_keyboard");
        return;
      }
      const tab = await recheck(candidate).catch(() => undefined);
      if (!tab) continue;
      const probed = await probeBrowserActivity(
        tab,
        candidate.conversation,
        Date.now(),
        Date.now() - seconds * 1000,
      ).catch(() => undefined);
      if (
        !probed ||
        !("current" in probed) ||
        probed.current.document !== candidate.document
      )
        continue;
      target = candidate;
      break;
    }
    const dataUrl = target
      ? await clipboard.prepareImage(capture).catch(() => undefined)
      : undefined;
    const copy = () =>
      clipboardReady
        ? Promise.resolve(true)
        : clipboard.copyImage(dataUrl ? { dataUrl } : capture).then(
            () => true,
            () => false,
          );
    const initialCopy = prefs.chatgptCopyClipboard
      ? copy()
      : Promise.resolve(false);
    const attached = !!(
      target &&
      dataUrl &&
      (await attachToChat(target, dataUrl).catch(() => false))
    );
    let copied = await initialCopy;
    if (!attached || !target) {
      if (!copied) copied = await copy();
      if (!copied) throw commandError("chatgpt_both_failed");
      if (!context.window.incognito && "error" in selected) {
        if ("detail" in selected) await logBrowserError(selected.detail);
        else if (desktop?.error) await logBrowserError(selected.error);
      }
      throw commandError(
        target
          ? "chatgpt_uncertain"
          : terminal
            ? "chatgpt_or_terminal_recent"
            : desktop?.error === "chatgpt_desktop_recent" &&
                "error" in selected &&
                selected.error === "chatgpt_recent"
              ? "chatgpt_neither_recent"
              : (desktop?.error ??
                ("error" in selected ? selected.error : "chatgpt_recent")),
      );
    }
    const focused = await revealChat(target).then(
      () => true,
      () => false,
    );
    if (prefs.chatgptCopyClipboard && !copied)
      throw commandError("chatgpt_copy_failed");
    if (!focused) throw commandError("chatgpt_focus_failed");
  };

  return { register, screenshot };
}
