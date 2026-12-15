import {
  beginVisit,
  finishedVisit,
  websiteHostname,
  type Visit,
} from "../domain/timeline";
import {
  enabledKey,
  isEnabled,
  permitted,
  requestWebsiteTime,
  statusKey,
} from "./settings";

const visitKey = "mods.websiteTime.visit";
const checkpoint = "website-time-checkpoint";
// Chrome's idle event uses a 60-second threshold by default.
const idleSeconds = 60;
// Chrome omits this namespace until the optional permission is granted.
const optional: { idle?: typeof chrome.idle } = chrome;

type Boundary =
  | { kind: "refresh" | "stop" | "checkpoint" }
  | { kind: "navigated"; tabId: number; hostname: string | undefined }
  | { kind: "removed"; tabId: number }
  | { kind: "activated"; windowId: number; tabId: number };

export function registerWebsiteTime() {
  if (chrome.extension.inIncognitoContext) return;

  let enabled: boolean | Promise<boolean> = isEnabled();
  let pending = Promise.resolve();
  let delivery = Promise.resolve();
  let generation = 0;
  let listeningForIdle = false;

  function idleChanged(state: "active" | "idle" | "locked") {
    enqueue({ kind: state === "active" ? "refresh" : "stop" });
  }

  function watchIdle(active: boolean) {
    const event = optional.idle?.onStateChanged;
    if (active && event && !listeningForIdle) {
      event.addListener(idleChanged);
      listeningForIdle = true;
    } else if (!active && listeningForIdle) {
      event?.removeListener(idleChanged);
      listeningForIdle = false;
    }
  }

  async function focusedSite() {
    const window = await chrome.windows.getLastFocused({
      windowTypes: ["normal", "popup"],
    });
    if (!window.focused || window.incognito || window.id === undefined) return;
    const [tab] = await chrome.tabs.query({
      active: true,
      windowId: window.id,
    });
    if (!tab || tab.id === undefined || tab.incognito || tab.discarded) return;
    const hostname = websiteHostname(tab.url);
    if (hostname) return { hostname, tabId: tab.id, windowId: window.id };
  }

  async function processBoundary(
    boundary: Boundary,
    at: number,
    dispose: boolean,
    queuedGeneration: number,
  ) {
    const active = await enabled;
    if (queuedGeneration !== generation || (!active && !dispose)) return;
    const allowed = active && (await permitted());
    watchIdle(allowed);
    if (!allowed) {
      await chrome.storage.session.remove([visitKey, statusKey]);
      await chrome.alarms.clear(checkpoint);
      return;
    }

    const cached = await chrome.storage.session.get(visitKey);
    const visit = cached[visitKey] as Visit | undefined;
    if (
      (boundary.kind === "removed" || boundary.kind === "navigated") &&
      visit &&
      visit.tabId !== boundary.tabId
    )
      return;
    if (boundary.kind === "removed" && !visit) return;
    if (
      boundary.kind === "activated" &&
      visit &&
      visit.windowId !== boundary.windowId
    )
      return;
    if (boundary.kind === "checkpoint" && (!visit || at < visit.deadline))
      return;

    const site =
      boundary.kind !== "stop" &&
      (await optional.idle?.queryState(idleSeconds)) === "active"
        ? await focusedSite().catch(() => undefined)
        : undefined;
    const sameSite =
      site &&
      visit &&
      site.hostname === visit.hostname &&
      site.tabId === visit.tabId &&
      site.windowId === visit.windowId;
    const ended =
      boundary.kind === "removed" ||
      (boundary.kind === "navigated" &&
        boundary.hostname !== visit?.hostname) ||
      (boundary.kind === "activated" && boundary.tabId !== visit?.tabId);
    if (
      !ended &&
      boundary.kind !== "checkpoint" &&
      sameSite &&
      at < visit.deadline
    )
      return;

    // A checkpoint has no timestamp for a missed focus or tab transition.
    // Discard the interval if the focused site cannot corroborate it.
    const previous =
      boundary.kind === "checkpoint" && !sameSite
        ? undefined
        : finishedVisit(visit, at);
    if (site) {
      // Count from the new sample. Continue at the old boundary only when the
      // checkpoint verified the same tab and the gap was within alarm jitter.
      const continued = boundary.kind === "checkpoint" && previous && sameSite;
      const next = beginVisit(site, continued ? visit.deadline : Date.now());
      await chrome.storage.session.set({ [visitKey]: next });
      await chrome.alarms.create(checkpoint, { when: next.deadline });
    } else {
      await chrome.storage.session.remove(visitKey);
      await chrome.alarms.clear(checkpoint);
    }
    if (previous) {
      // Desktop queries and delivery can take longer than a rapid tab switch.
      // Keep browser sampling independent of the ordered native writes.
      delivery = delivery
        .then(async () => {
          if (!(await enabled) || queuedGeneration !== generation) return;
          const status = await requestWebsiteTime({
            action: "website-time-focus-write",
            ...previous,
          });
          if (queuedGeneration !== generation) return;
          if (status === "ok") await chrome.storage.session.remove(statusKey);
          else await chrome.storage.session.set({ [statusKey]: status });
        })
        .catch(() => undefined);
    }
  }

  function enqueue(boundary: Boundary, dispose = false) {
    if (enabled === false && !dispose) return;
    const at = Date.now();
    const queuedGeneration = generation;
    pending = pending
      .then(() => processBoundary(boundary, at, dispose, queuedGeneration))
      .catch(() => undefined);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !Object.hasOwn(changes, enabledKey)) return;
    generation++;
    enabled = changes[enabledKey]?.newValue === true;
    enqueue({ kind: "refresh" }, true);
  });
  chrome.runtime.onStartup.addListener(() => {
    enqueue({ kind: "refresh" });
  });
  chrome.runtime.onInstalled.addListener(() => {
    enqueue({ kind: "refresh" });
  });
  chrome.permissions.onAdded.addListener(({ permissions }) => {
    if (
      permissions?.some((name) => name === "idle" || name === "nativeMessaging")
    )
      enqueue({ kind: "refresh" });
  });
  chrome.permissions.onRemoved.addListener(({ permissions }) => {
    if (
      permissions?.some((name) => name === "idle" || name === "nativeMessaging")
    ) {
      generation++;
      enqueue({ kind: "stop" }, true);
    }
  });
  chrome.windows.onFocusChanged.addListener((id) => {
    enqueue({
      kind: id === chrome.windows.WINDOW_ID_NONE ? "stop" : "refresh",
    });
  });
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    enqueue({ kind: "activated", tabId, windowId });
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (
      enabled !== false &&
      tab.active &&
      !tab.incognito &&
      change.url !== undefined
    )
      enqueue({
        kind: "navigated",
        tabId,
        hostname: websiteHostname(change.url),
      });
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    enqueue({ kind: "removed", tabId });
  });
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === checkpoint) enqueue({ kind: "checkpoint" });
  });

  // Re-register the permission-controlled listener when the worker wakes.
  // Focus and alarm listeners are registered synchronously for event delivery.
  watchIdle(true);
  const initial = enabled;
  void initial
    .then(async (active) => {
      const allowed = active && (await permitted());
      if (enabled !== initial) return;
      enabled = active;
      watchIdle(allowed);
    })
    .catch(() => undefined);
}
