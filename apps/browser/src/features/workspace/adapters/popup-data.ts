import type { Tab } from "../../../contracts/browser";
import type { PopupDiscardSource } from "../../../contracts/tab-discard";
import { succeeded } from "../../../contracts/action-messages";
import { MEDIA_ORIGINS } from "../../../contracts/media";
import { createBrowserPort } from "../../../platform/chrome/browser";
import {
  tabSettingsClient,
  discardHostname,
  discardProtection,
  matchesPopupDiscardScope,
  discardSelectedTabs,
} from "../../tabs/public-ui";
import { domainWarningPreview } from "../../domain-warning/public-ui";
import { linkRulesPreview } from "../../link-rules/public-ui";
import {
  middleClickPreview,
  setMiddleClick,
} from "../../middle-click-search/public-ui";
import {
  hasRdpToolbarTool,
  loadRdpPreferences,
  enableRdp,
} from "../../rdp-download/public-ui";
import { mediaBrowser, tabMonoActive } from "../../media/public-ui";
import {
  recorderSnapshot,
  setRecorderRecording,
} from "../../performance/public-ui";
import { playlistTab } from "../../playlist-duration/public-ui";
import type { PopupTool } from "../domain/popup-tools";

export type PopupData = {
  summary: string;
  details?: string[];
  host?: string;
  mono?: boolean;
  media?: { id: number; title: string; muted: boolean }[];
  rdpEnabled?: boolean;
  recorderAction?: "start" | "resume" | "pause";
  middleClick?: { enabled: boolean; granted: boolean };
  playlist?: NonNullable<ReturnType<typeof playlistTab>>;
};

export type PopupDiscardPreview = {
  source: PopupDiscardSource;
  tabs: { id: number; windowId: number; url: string; title: string }[];
};

export async function popupSource() {
  const tab = (
    await chrome.tabs.query({
      active: true,
      currentWindow: true,
      windowType: "normal",
    })
  )[0];
  return tab?.id === undefined
    ? undefined
    : { ...tab, id: tab.id, url: tab.url ?? "" };
}

export function watchPopupSource(refresh: () => void, includeComplete = false) {
  const update: Parameters<typeof chrome.tabs.onUpdated.addListener>[0] = (
    _id,
    change,
    tab,
  ) => {
    if (
      tab.active &&
      (change.url !== undefined ||
        change.status === "loading" ||
        (includeComplete && change.status === "complete"))
    )
      refresh();
  };
  chrome.tabs.onActivated.addListener(refresh);
  chrome.tabs.onUpdated.addListener(update);
  chrome.windows.onFocusChanged.addListener(refresh);
  return () => {
    chrome.tabs.onActivated.removeListener(refresh);
    chrome.tabs.onUpdated.removeListener(update);
    chrome.windows.onFocusChanged.removeListener(refresh);
  };
}

export function watchPopupAudio(refresh: () => void) {
  const port = mediaBrowser();
  let timer: ReturnType<typeof setTimeout> | undefined;
  port.watchAudio(() => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 150);
  });
  return () => {
    clearTimeout(timer);
    port.dispose();
  };
}

async function discardTabs(source: Tab) {
  const port = createBrowserPort(chrome);
  return (await port.tabs.query({ windowType: "normal" })).filter(
    (tab) => tab.incognito === source.incognito && discardHostname(tab.url),
  );
}

export async function previewDiscard(
  source: Tab,
  scope: PopupDiscardSource["scope"],
): Promise<PopupDiscardPreview> {
  const popupSource = {
    id: source.id,
    url: source.url,
    windowId: source.windowId,
    scope,
  };
  const tabs = (await discardTabs(source))
    .filter(
      (tab) =>
        matchesPopupDiscardScope(tab, popupSource) &&
        !discardProtection(tab, {
          sourceTabId: source.id,
          includeActive: scope === "current",
          includePinned: false,
          includeAudible: false,
        }),
    )
    .map(({ id, windowId, url, title }) => ({
      id,
      windowId,
      url,
      title: title ?? "Untitled tab",
    }));
  return { source: popupSource, tabs };
}

export async function confirmDiscard(preview: PopupDiscardPreview) {
  const result = await discardSelectedTabs({
    popupSource: preview.source,
    sourceTabId: preview.source.id,
    includeActive: preview.source.scope === "current",
    includePinned: false,
    includeAudible: false,
    tabs: preview.tabs.map(({ id, windowId, url }) => ({ id, windowId, url })),
  });
  const skipped = Object.values(result.skipped).reduce(
    (sum, count) => sum + count,
    0,
  );
  return `Discarded ${result.discarded} · Skipped ${skipped}`;
}

export async function mediaAction(
  source: Tab,
  type: "focus-tab" | "mute-tab" | "pause-tab",
  tabId: number,
) {
  if (
    type === "pause-tab" &&
    !(await chrome.permissions.request({ origins: MEDIA_ORIGINS }))
  )
    throw Error("Website access was declined.");
  await recheckSource(source);
  const result: unknown = await chrome.runtime.sendMessage({
    target: "background",
    type,
    tabId,
  });
  if (!succeeded(result))
    throw Error(
      type === "pause-tab"
        ? "Could not pause media in this tab."
        : "This tab is no longer available.",
    );
}

async function recheckSource(source: Tab) {
  const current = await popupSource();
  if (
    current?.id !== source.id ||
    current.url !== source.url ||
    current.windowId !== source.windowId ||
    current.pendingUrl
  )
    throw Error("The current page changed. Reopen the popup and try again.");
}

export async function updateRdp(source: Tab, enabled: boolean) {
  await recheckSource(source);
  if (!(await hasRdpToolbarTool(source)))
    throw Error("This portal is unavailable.");
  await enableRdp(enabled);
}

export { setMiddleClick };

export async function updateRecorder(
  source: Tab,
  recording: boolean,
  signal: AbortSignal,
) {
  await recheckSource(source);
  if (source.incognito)
    throw Error("The desktop recorder is unavailable in private windows.");
  await setRecorderRecording(recording, signal);
}

export async function loadPopupData(
  id: PopupTool,
  source: Tab | undefined,
  signal: AbortSignal,
): Promise<PopupData | undefined> {
  const url = source?.url ?? "";
  switch (id) {
    case "tab-switching": {
      const settings = await tabSettingsClient().readTabSettings();
      return {
        summary: settings.includeOtherWindows
          ? "All browser windows"
          : "This window",
        details: [
          settings.resetAfterPause
            ? `Fresh switch after ${settings.pauseMs / 1000} seconds`
            : "Keep the recent-tab sequence after a pause",
        ],
      };
    }
    case "full-page-screenshots":
      return { summary: "" };
    case "screenshot-tools":
      return { summary: "Copy the visible page" };
    case "quick-bookmark":
      return { summary: "Save this page or find a bookmark" };
    case "media-controls": {
      if (!source) return { summary: "No tabs playing audio" };
      const [audible, muted, mono] = await Promise.all([
        chrome.tabs.query({ windowType: "normal", audible: true }),
        chrome.tabs.query({ windowType: "normal", muted: true }),
        tabMonoActive(source.id).catch(() => false),
      ]);
      const results = [
        ...new Map(
          [...audible, ...muted]
            .filter(
              (tab) =>
                tab.incognito === source.incognito && tab.id !== undefined,
            )
            .map((tab) => [tab.id, tab]),
        ).values(),
      ];
      const playing = results.filter(
        (tab) => tab.audible && !tab.mutedInfo?.muted,
      ).length;
      const quiet = results.filter((tab) => tab.mutedInfo?.muted).length;
      return {
        summary:
          [
            playing ? `${playing} playing audio` : "",
            quiet ? `${quiet} muted` : "",
          ]
            .filter(Boolean)
            .join(" · ") || "No tabs playing audio",
        mono,
        media: results.map((tab) => ({
          id: tab.id ?? -1,
          title: tab.title ?? "Untitled tab",
          muted: !!tab.mutedInfo?.muted,
        })),
      };
    }
    case "tab-discarder": {
      if (!source) return;
      const tabs = await discardTabs(source);
      const unloaded = tabs.filter((tab) => tab.discarded).length;
      return {
        summary: `${tabs.length - unloaded} loaded · ${unloaded} discarded`,
        host: discardHostname(url),
      };
    }
    case "performance-monitor": {
      if (source?.incognito) return;
      const recorder = await recorderSnapshot(signal);
      const latest = recorder?.latest;
      const summary = !recorder
        ? "Desktop recorder unavailable"
        : recorder.settings.mode === "off"
          ? "Recorder off"
          : recorder.settings.mode === "paused"
            ? "Recorder paused"
            : recorder.running
              ? "Recording"
              : "Recorder stopped";
      const available = latest
        ? `${(latest.ramAvailable / 1024 ** 3).toFixed(1)} GiB RAM available`
        : "";
      const cpu = latest
        ? `System CPU ${latest.systemCpu === null ? "—" : `${latest.systemCpu}%`}`
        : "";
      return {
        summary: latest ? `${summary} · ${cpu} · ${available}` : summary,
        ...(recorder && {
          recorderAction:
            recorder.settings.mode === "paused"
              ? "resume"
              : recorder.settings.mode === "recording" && recorder.running
                ? "pause"
                : "start",
        }),
        details: latest
          ? [
              `Chrome CPU ${latest.chromeCpu === null ? "—" : `${latest.chromeCpu}%`}`,
              `Last sample ${new Date(latest.at).toLocaleString()}`,
            ]
          : [],
      };
    }
    case "link-opening-rules": {
      const rules = await linkRulesPreview(url);
      if (!rules) return;
      return {
        summary: rules.length
          ? `${rules.length} matching ${rules.length === 1 ? "rule" : "rules"}`
          : "No active rules match this page",
        details: rules.slice(0, 10),
      };
    }
    case "middle-click-search": {
      const snapshot = await middleClickPreview(url);
      if (!snapshot) return;
      return {
        summary: `${snapshot.engine} · ${snapshot.availability}`,
        middleClick: { enabled: snapshot.enabled, granted: snapshot.granted },
      };
    }
    case "unicode-domain-warning": {
      if (!source) return;
      const snapshot = await domainWarningPreview(
        url,
        source.id,
        source.incognito,
      );
      if (!snapshot) return;
      return {
        summary: snapshot.unicode ?? snapshot.ascii,
        details: [
          snapshot.exception ?? snapshot.status,
          ...(snapshot.unicode ? [`Punycode ${snapshot.ascii}`] : []),
        ],
      };
    }
    case "rdp-tools": {
      if (!source || !(await hasRdpToolbarTool(source))) return;
      const settings = await loadRdpPreferences();
      return {
        summary: settings.enabled
          ? "Automatic download on"
          : "Automatic download off",
        rdpEnabled: settings.enabled,
        details: settings.portal
          ? [`Desktop ${settings.portal.desktop}`]
          : ["No desktop selected"],
      };
    }
    case "playlist-duration": {
      const playlist = playlistTab(url);
      if (playlist && source) return { summary: "", playlist };
      return;
    }
  }
}
