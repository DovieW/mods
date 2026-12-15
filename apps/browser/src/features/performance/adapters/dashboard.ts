import {
  editorProfile,
  readSettings,
  settingChanges,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  HOUR_MS,
  HISTORY_MS,
  PROFILE_DURATION_KEY,
  PROFILE_KEY,
  TAB_EVENT_PREFIX,
  TAB_TRACKING_KEY,
  profileDuration,
  type Profile,
  type Recorder,
  type Sample,
  type TabEvent,
} from "../../../contracts/performance";

const helper = "com.doview.browser_mods";
const native: chrome.permissions.Permissions = {
  permissions: ["nativeMessaging"],
};
const usableTab = (tab: chrome.tabs.Tab) => !tab.incognito;

export function openRecorder(handlers: {
  ready: (status: Recorder) => void;
  state: (status: Recorder) => void;
  disconnected: () => void;
}) {
  const port = chrome.runtime.connectNative(helper);
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let id = 0;
  let connected = true;
  const disconnect = (error = Error("The desktop helper disconnected.")) => {
    if (!connected) return;
    connected = false;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    port.disconnect();
    handlers.disconnected();
  };
  port.onDisconnect.addListener(() => {
    if (chrome.runtime.lastError)
      disconnect(Error("The desktop helper connection failed."));
    else disconnect();
  });
  port.onMessage.addListener((raw: unknown) => {
    if (!raw || typeof raw !== "object" || !("type" in raw)) return;
    const value: unknown = "value" in raw ? raw.value : undefined;
    if (
      (raw.type === "ready" || raw.type === "state") &&
      value &&
      typeof value === "object" &&
      "protocol" in value &&
      value.protocol === 1
    ) {
      if (raw.type === "ready") handlers.ready(value as Recorder);
      else handlers.state(value as Recorder);
    } else if (
      raw.type === "response" &&
      "id" in raw &&
      typeof raw.id === "number"
    ) {
      const entry = pending.get(raw.id);
      if (!entry) return;
      pending.delete(raw.id);
      if ("error" in raw) entry.reject(Error(String(raw.error)));
      else entry.resolve(value);
    } else {
      // Earlier RDP-only helpers return their ordinary invalid-request response.
      disconnect();
    }
  });
  port.postMessage({ action: "performance", protocol: 1 });

  function ask<T>(action: string, detail: object = {}): Promise<T> {
    if (!connected)
      return Promise.reject(Error("The desktop helper is disconnected."));
    const request = ++id;
    return new Promise<unknown>((resolve, reject) => {
      pending.set(request, { resolve, reject });
      try {
        port.postMessage({ action, id: request, ...detail });
      } catch {
        disconnect();
      }
    }) as Promise<T>;
  }
  async function history(
    since: number,
    active: () => boolean,
  ): Promise<Sample[]> {
    const result: Sample[] = [];
    const { hours } = await ask<{ hours: number[] }>("history-index", {
      since,
    });
    for (const hour of hours) {
      if (!active()) break;
      const { samples } = await ask<{ samples: Sample[] }>("history", { hour });
      for (const sample of samples) {
        if (sample.at >= since) result.push(sample);
      }
    }
    return result;
  }
  return { ask, history, disconnect };
}

export function exportJson(name: string, data: object) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download =
    "browser-mods-" +
    name +
    "-" +
    new Date().toISOString().slice(0, 10) +
    ".json";
  anchor.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}

export const dashboardPort = {
  allowed: () => chrome.permissions.contains(native),
  allow: () => chrome.permissions.request(native),
  watchPermission(refresh: () => void) {
    chrome.permissions.onAdded.addListener(refresh);
    chrome.permissions.onRemoved.addListener(refresh);
    return () => {
      chrome.permissions.onAdded.removeListener(refresh);
      chrome.permissions.onRemoved.removeListener(refresh);
    };
  },
  privateMode: () => chrome.extension.inIncognitoContext,
  async tabs() {
    const list = await chrome.tabs.query({ windowType: "normal" });
    return list.filter(usableTab).map((tab) => ({
      id: tab.id ?? -1,
      windowId: tab.windowId,
      index: tab.index,
      active: tab.active,
      title: tab.title ?? tab.url ?? "Untitled",
      discarded: tab.discarded,
      pinned: tab.pinned,
      audible: Boolean(tab.audible),
      address: tab.url ?? "",
    }));
  },
  focus: async (id: number) => {
    const tab = await chrome.tabs.get(id);
    if (tab.incognito) throw Error("This tab is unavailable.");
    if (tab.groupId !== -1)
      await chrome.tabGroups.update(tab.groupId, { collapsed: false });
    await chrome.tabs.update(id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  },
  watchTabs(refresh: () => void) {
    const update: Parameters<typeof chrome.tabs.onUpdated.addListener>[0] = (
      _id,
      change,
      tab,
    ) => {
      if (
        usableTab(tab) &&
        ["title", "url", "discarded", "pinned", "audible"].some((key) =>
          Object.hasOwn(change, key),
        )
      )
        refresh();
    };
    chrome.tabs.onUpdated.addListener(update);
    const events = [
      chrome.tabs.onCreated,
      chrome.tabs.onRemoved,
      chrome.tabs.onMoved,
      chrome.tabs.onAttached,
      chrome.tabs.onReplaced,
      chrome.tabs.onActivated,
    ] as const;
    for (const event of events) event.addListener(refresh);
    return () => {
      chrome.tabs.onUpdated.removeListener(update);
      for (const event of events) event.removeListener(refresh);
    };
  },
  async eventHistory(from = Date.now() - HISTORY_MS) {
    const first = Math.floor(Math.max(from, Date.now() - HISTORY_MS) / HOUR_MS);
    const last = Math.floor(Date.now() / HOUR_MS);
    const keys = Array.from(
      { length: Math.max(0, last - first + 1) },
      (_, index) => `${TAB_EVENT_PREFIX}${first + index}`,
    );
    const buckets = await chrome.storage.local.get(keys);
    return (Object.values(buckets) as TabEvent[][])
      .flat()
      .filter((event) => event.at >= from)
      .sort((a, b) => a.at - b.at);
  },
  async config() {
    const [settings, session] = await Promise.all([
      readSettings(
        "local",
        [TAB_TRACKING_KEY, PROFILE_DURATION_KEY],
        editorProfile(),
      ),
      chrome.storage.session.get(PROFILE_KEY),
    ]);
    return {
      trackTabs: settings[TAB_TRACKING_KEY] === true,
      seconds: profileDuration(settings[PROFILE_DURATION_KEY]),
      profile: session[PROFILE_KEY] as Profile | undefined,
    };
  },
  watchConfig(refresh: () => void, refreshEvents: () => void) {
    const changed: Parameters<
      typeof chrome.storage.onChanged.addListener
    >[0] = (changes, area) => {
      if (
        (area === "session" && changes[PROFILE_KEY]) ||
        (area === "local" &&
          Object.keys(
            settingChanges(changes, area, "local", Boolean(editorProfile())),
          ).some(
            (key) => key === TAB_TRACKING_KEY || key === PROFILE_DURATION_KEY,
          ))
      )
        refresh();
      if (
        area === "local" &&
        Object.keys(changes).some((key) => key.startsWith(TAB_EVENT_PREFIX))
      )
        refreshEvents();
    };
    chrome.storage.onChanged.addListener(changed);
    return () => {
      chrome.storage.onChanged.removeListener(changed);
    };
  },
  trackTabs: (enabled: boolean) =>
    writeSettings("local", { [TAB_TRACKING_KEY]: enabled }),
  duration: (seconds: number) =>
    writeSettings("local", {
      [PROFILE_DURATION_KEY]: profileDuration(seconds),
    }),
  async command(type: "stop" | "clear-events") {
    const response = await chrome.runtime.sendMessage<
      unknown,
      { ok: boolean } | undefined
    >({
      type: "mods.performance." + type,
    });
    if (!response?.ok) throw Error("The request could not be completed.");
  },
  async shortcut() {
    const commands = await chrome.commands.getAll();
    return (
      commands.find(
        (command) => command.name === "performance-profile-current-tab",
      )?.shortcut ?? ""
    );
  },
};

export type InventoryTab = Awaited<
  ReturnType<typeof dashboardPort.tabs>
>[number];

export async function recorderSnapshot(
  signal: AbortSignal,
): Promise<Recorder | undefined> {
  return withRecorder(signal, 1200, (_connection, status) =>
    Promise.resolve(status),
  );
}

export async function setRecorderRecording(
  recording: boolean,
  signal: AbortSignal,
) {
  const status = await withRecorder(signal, 2500, (connection, current) =>
    connection.ask<Recorder>("configure", {
      settings: {
        ...current.settings,
        mode: recording ? "recording" : "paused",
      },
    }),
  );
  if (!status) throw Error("The desktop recorder did not respond.");
}

async function withRecorder(
  signal: AbortSignal,
  timeout: number,
  use: (
    connection: ReturnType<typeof openRecorder>,
    status: Recorder,
  ) => Promise<Recorder>,
): Promise<Recorder | undefined> {
  if (
    dashboardPort.privateMode() ||
    !(await dashboardPort.allowed()) ||
    signal.aborted
  )
    return;
  return new Promise((resolve, reject) => {
    let settled = false;
    const controller = openRecorder({
      ready: (value) => {
        if (!settled)
          void use(controller, value).then(
            (status) => {
              finish(status);
            },
            (error: unknown) => {
              finish(
                undefined,
                error instanceof Error
                  ? error
                  : Error("The desktop helper could not apply this change."),
              );
            },
          );
      },
      state: () => {},
      disconnected: () => {
        finish();
      },
    });
    const timer = setTimeout(() => {
      finish();
    }, timeout);
    const abort = () => {
      finish();
    };
    function finish(value?: Recorder, error?: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(value);
      controller.disconnect();
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}
