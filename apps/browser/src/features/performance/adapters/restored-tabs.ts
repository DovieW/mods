import type { Tab } from "../../../contracts/browser";
import { PAUSE_RESTORED_TABS_KEY } from "../../../contracts/performance";
import { loadRestoreExemptions } from "../../url-rules/public";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { listenerScope } from "../../../platform/chrome/listeners";
import { createRestoredTabsJournal } from "./restored-tabs-journal";
import {
  pausedTabUrl,
  restoreAddressOf,
  maxRestoredTabs,
  restoredAddress,
  showsStartupRestore,
  windowLayout,
} from "../domain/restored-tabs";

const closedWindowsKey = "mods.performance.recentlyClosed.v1";
const maxRecentEntries = 10;
const maxNewWindows = 8;
const batchSize = 16;
const restoreWindowMs = 2_000;

type ClosedEntry = { id: string; fingerprint?: string };

function storedClosedEntries(value: unknown): ClosedEntry[] {
  if (!Array.isArray(value) || value.length > maxRecentEntries) return [];
  return (value as unknown[]).flatMap((entry) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      !("id" in entry) ||
      typeof entry.id !== "string" ||
      !/^(window|tab):\d+$/.test(entry.id)
    )
      return [];
    const { id } = entry;
    return "fingerprint" in entry &&
      typeof entry.fingerprint === "string" &&
      /^[0-9a-f]{64}$/.test(entry.fingerprint)
      ? [{ id, fingerprint: entry.fingerprint }]
      : [{ id }];
  });
}

async function fingerprint(tabs: chrome.tabs.Tab[]) {
  const layout = windowLayout(tabs);
  if (layout === undefined) return;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(layout),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function capturedTabs(tabCapture: typeof chrome.tabCapture | undefined) {
  return new Set(
    (await tabCapture?.getCapturedTabs())
      ?.filter(({ status }) => status === "pending" || status === "active")
      .map(({ tabId }) => tabId),
  );
}

export function registerRestoredTabs(api: BrowserPort) {
  const journal = createRestoredTabsJournal(api);
  const newWindows = new Map<
    number,
    { createdAt: number; restored: Set<number> }
  >();
  let setting: boolean | undefined;
  let settingRead: Promise<void> | undefined;
  let revision = 0;
  let startupTabs: Map<number, chrome.tabs.Tab> | undefined;
  let sessionsScope: ReturnType<typeof listenerScope> | undefined;
  let pendingSnapshot:
    | { sessions: typeof chrome.sessions; changedAt: number; compare: boolean }
    | undefined;
  let clearSnapshot = false;
  let processingSnapshots = false;

  async function enabled() {
    if (setting === undefined) {
      const current = revision;
      settingRead ??= (async () => {
        try {
          const stored = await api.storage.local.get(PAUSE_RESTORED_TABS_KEY);
          if (current === revision)
            setting = stored[PAUSE_RESTORED_TABS_KEY] === true;
        } finally {
          settingRead = undefined;
        }
      })();
      await settingRead;
    }
    return setting === true;
  }

  async function pause(tabs: Tab[], allowed: () => boolean, deadline: number) {
    const eligible = tabs
      .filter((tab) => !tab.incognito && tab.mutedInfo?.reason !== "capture")
      .sort((a, b) => Number(b.active) - Number(a.active))
      .slice(0, maxRestoredTabs)
      .flatMap((tab) => {
        const address = restoreAddressOf(tab);
        const url = address && restoredAddress(address);
        return url ? [{ tab, address, url }] : [];
      });
    if (!eligible.length) return;
    const exempt = await loadRestoreExemptions();
    const targets = eligible.filter(({ url }) => !exempt(url));

    for (let i = 0; i < targets.length; i += batchSize) {
      if (!allowed() || Date.now() > deadline) return;
      const plans = await journal.remember(targets.slice(i, i + batchSize));
      const checked = await Promise.all(
        plans.map(async (plan) => ({
          ...plan,
          live: await api.tabs.get(plan.tab.id).catch(() => undefined),
        })),
      );
      const captured = await capturedTabs(api.tabCapture);
      const skipped = await Promise.all(
        checked.map(async ({ tab, address, token, live }) => {
          if (
            !allowed() ||
            Date.now() > deadline ||
            captured.has(tab.id) ||
            !live ||
            live.incognito ||
            live.windowId !== tab.windowId ||
            restoreAddressOf(live) !== address ||
            live.mutedInfo?.reason === "capture"
          )
            return token;
          try {
            await api.tabs.update(tab.id, { url: pausedTabUrl(token) });
          } catch {
            return token;
          }
        }),
      );
      await journal.release(skipped.filter((token) => token !== undefined));
    }
  }

  async function startup(
    started: number,
    created: Map<number, chrome.tabs.Tab>,
  ) {
    const active = await enabled();
    if (!active && !(await journal.hasEntries())) return;
    const current = revision;
    const tabs = await api.tabs.query({ windowType: "normal" });
    const rebind = journal.rebind(tabs);
    if (!active) {
      await rebind;
      return;
    }
    const pausing = pause(
      tabs.filter((tab) => {
        const initial = created.get(tab.id);
        return (
          showsStartupRestore(tab, started) ||
          (initial?.url === tab.url &&
            initial.windowId === tab.windowId &&
            initial.lastAccessed > 0 &&
            initial.lastAccessed < started)
        );
      }),
      () => setting === true && revision === current,
      started + restoreWindowMs,
    );
    await Promise.all([rebind, pausing]);
  }

  function rememberWindow(window: chrome.windows.Window) {
    if (window.type !== "normal" || window.incognito || window.id === undefined)
      return;
    newWindows.set(window.id, { createdAt: Date.now(), restored: new Set() });
    if (newWindows.size > maxNewWindows) {
      const oldest = newWindows.keys().next().value;
      if (oldest !== undefined) newWindows.delete(oldest);
    }
  }

  async function checkRecentlyClosed(
    sessions: typeof chrome.sessions,
    changedAt: number,
    compare: boolean,
  ) {
    const scope = sessionsScope;
    if (!(await enabled()) || !scope || sessions !== api.sessions) return;
    const current = revision;
    const allowed = () =>
      setting === true &&
      current === revision &&
      sessionsScope === scope &&
      sessions === api.sessions;
    const [stored, entries] = await Promise.all([
      api.storage.session.get(closedWindowsKey),
      sessions.getRecentlyClosed({ maxResults: maxRecentEntries }),
    ]);
    if (!allowed()) return;
    const previous = storedClosedEntries(stored[closedWindowsKey]);
    const next = await Promise.all(
      entries.map(async ({ window, tab }): Promise<ClosedEntry | undefined> => {
        const id = window?.sessionId
          ? "window:" + window.sessionId
          : tab?.sessionId
            ? "tab:" + tab.sessionId
            : undefined;
        if (!id) return;
        const before = previous.find((entry) => entry.id === id);
        if (before) return before;
        const layout =
          window?.type === "normal" && !window.incognito && window.tabs
            ? await fingerprint(window.tabs)
            : undefined;
        return layout ? { id, fingerprint: layout } : { id };
      }),
    );
    if (!allowed() || next.some((entry) => entry === undefined)) return;
    const previousIds = previous.map(({ id }) => id);
    const nextIds = next.map((entry) => entry?.id);
    if (previousIds.join(",") === nextIds.join(",")) return;

    const removed = previous.filter(({ id }) => !nextIds.includes(id));
    const missing = removed.at(0)?.fingerprint;
    const noNewEntries = nextIds.every((id) => id && previousIds.includes(id));
    await api.storage.session.set({ [closedWindowsKey]: next });
    // Disappearance without an addition distinguishes consumption of a recent
    // entry from an old entry dropping out of the fixed-length recent list.
    if (compare && missing && removed.length === 1 && noNewEntries) {
      const fresh = [...newWindows].filter(
        ([, { createdAt, restored }]) =>
          restored.size > 0 &&
          createdAt <= changedAt &&
          Date.now() - createdAt <= restoreWindowMs,
      );
      const matches = (
        await Promise.all(
          fresh.map(async ([id, { restored }]) => {
            const tabs = await api.tabs.query({ windowId: id }).catch(() => []);
            tabs.sort((a, b) => a.index - b.index);
            return tabs.some((tab) => restored.has(tab.id)) &&
              (await fingerprint(tabs)) === missing
              ? { id, tabs }
              : null;
          }),
        )
      ).filter((match) => match !== null);
      const [match] = matches;
      if (match && matches.length === 1) {
        const { id, tabs } = match;
        newWindows.delete(id);
        await pause(tabs, allowed, changedAt + restoreWindowMs);
      }
    }
  }

  async function drainSnapshots() {
    if (processingSnapshots) return;
    processingSnapshots = true;
    try {
      while (pendingSnapshot || clearSnapshot) {
        if (clearSnapshot) {
          clearSnapshot = false;
          await api.storage.session
            .remove(closedWindowsKey)
            .catch(() => undefined);
        }
        const request = pendingSnapshot;
        pendingSnapshot = undefined;
        if (request) {
          await checkRecentlyClosed(
            request.sessions,
            request.changedAt,
            request.compare,
          ).catch(() => undefined);
        }
      }
    } finally {
      processingSnapshots = false;
    }
  }

  function refreshRecentlyClosed(compare: boolean) {
    const sessions = api.sessions;
    if (!sessions || !sessionsScope) return;
    pendingSnapshot = {
      sessions,
      changedAt: Date.now(),
      compare: compare && pendingSnapshot?.compare !== false,
    };
    void drainSnapshots();
  }

  function listenForReopens() {
    const sessions = api.sessions;
    if (!sessions || sessionsScope || setting === false) return;
    sessionsScope = listenerScope();
    sessionsScope.listen(api.windows.onCreated, rememberWindow);
    sessionsScope.listen(sessions.onChanged, () => {
      refreshRecentlyClosed(true);
    });
  }

  function stopListeningForReopens(forget: boolean) {
    sessionsScope?.dispose();
    sessionsScope = undefined;
    newWindows.clear();
    pendingSnapshot = undefined;
    if (forget) {
      clearSnapshot = true;
      void drainSnapshots();
    }
  }

  function verifyReopenOptIn() {
    if (sessionsScope) {
      void (async () => {
        await enabled();
        if (setting === false) stopListeningForReopens(false);
      })().catch(() => undefined);
    }
  }

  // This shares the tab creation event already used by Link Rules. It
  // captures evidence only for startup and newly created Sessions windows.
  api.tabs.onCreated.addListener((tab) => {
    if (
      tab.id === undefined ||
      tab.incognito ||
      tab.discarded ||
      tab.status !== "unloaded" ||
      !tab.url
    )
      return;
    if (startupTabs && startupTabs.size < maxRestoredTabs)
      startupTabs.set(tab.id, tab);
    const candidate = newWindows.get(tab.windowId);
    if (candidate && candidate.restored.size < maxRestoredTabs)
      candidate.restored.add(tab.id);
  });
  api.runtime.onStartup.addListener(() => {
    const created = new Map<number, chrome.tabs.Tab>();
    startupTabs = created;
    void startup(Date.now(), created)
      .catch(() => undefined)
      .finally(() => {
        if (startupTabs === created) startupTabs = undefined;
      });
  });
  api.storage.local.onChanged.addListener((changes) => {
    if (!(PAUSE_RESTORED_TABS_KEY in changes)) return;
    revision++;
    setting = changes[PAUSE_RESTORED_TABS_KEY].newValue === true;
    if (setting) {
      listenForReopens();
      refreshRecentlyClosed(false);
    } else {
      stopListeningForReopens(true);
    }
  });
  api.permissions.onAdded.addListener(({ permissions }) => {
    if (!permissions?.includes("sessions")) return;
    listenForReopens();
    verifyReopenOptIn();
    refreshRecentlyClosed(false);
  });
  api.permissions.onRemoved.addListener(({ permissions }) => {
    if (!permissions?.includes("sessions")) return;
    stopListeningForReopens(true);
  });

  // Register synchronously so Chrome can wake the worker on a Sessions event.
  // With the optional grant present, verify the opt-in and tear down when off.
  listenForReopens();
  verifyReopenOptIn();
}
