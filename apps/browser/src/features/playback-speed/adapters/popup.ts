import type { Tab } from "../../../contracts/browser";
import type {
  PlaybackAction,
  PlaybackTarget,
} from "../../../contracts/playback-speed";
import { activeEditor } from "../../../core/settings-profiles/model";
import {
  grantedAt,
  maxSiteRules,
  mergeRules,
  pagePolicy,
  webUrl,
  type SiteRule,
} from "../domain/settings";
import { configKey, readPlaybackSettings } from "./config";
import { savePlaybackOptions } from "./options";
import { actOnPlayback, playbackConfig, playbackTargets } from "./target";

function containsMedia(audio: boolean) {
  return Boolean(document.querySelector(audio ? "video,audio" : "video"));
}

export async function readPlaybackPopup(source: Tab) {
  const config = await playbackConfig(chrome);
  if (
    !config?.settings.enabled ||
    !webUrl(source.url) ||
    source.pendingUrl ||
    source.discarded
  )
    return;
  const eligible =
    pagePolicy(config.settings, config.rules, source.url) &&
    grantedAt(config.origins, source.url);
  if (eligible)
    return {
      state: "eligible" as const,
      settings: config.settings,
      players: await playbackTargets(chrome, source, config),
    };
  if (source.incognito) return;
  await checkPopupSource(source);
  const result = await chrome.scripting
    .executeScript({
      target: { tabId: source.id },
      func: containsMedia,
      args: [config.settings.audio],
    })
    .catch(() => []);
  if (result[0]?.result) return { state: "blocked" as const };
}

export function watchPlaybackPopup(tabId: number, refresh: () => void) {
  let runtimePort: chrome.runtime.Port | undefined;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const queue = () => {
    if (disposed || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      refresh();
    }, 100);
  };

  function connect() {
    if (disposed || runtimePort) return;
    const port = chrome.tabs.connect(tabId, {
      name: "mods.playbackSpeed.popup",
    });
    runtimePort = port;
    port.onMessage.addListener(queue);
    port.onDisconnect.addListener(() => {
      if (chrome.runtime.lastError) {
        // The source document can disappear while the popup is still open.
      }
      if (runtimePort === port) runtimePort = undefined;
    });
  }

  function changed(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (area !== "local" || !(configKey in changes)) return;
    connect();
    queue();
  }

  const tabChanged: Parameters<typeof chrome.tabs.onUpdated.addListener>[0] = (
    id,
    change,
  ) => {
    if (
      id !== tabId ||
      (change.status !== "complete" && change.audible === undefined)
    )
      return;
    connect();
    queue();
  };
  chrome.tabs.onUpdated.addListener(tabChanged);
  chrome.storage.onChanged.addListener(changed);
  connect();
  return () => {
    disposed = true;
    clearTimeout(timer);
    runtimePort?.disconnect();
    chrome.tabs.onUpdated.removeListener(tabChanged);
    chrome.storage.onChanged.removeListener(changed);
  };
}

export async function applyPlaybackAction(
  source: Tab,
  target: PlaybackTarget,
  action: PlaybackAction,
) {
  return actOnPlayback(chrome, source, target, action);
}

async function checkPopupSource(source: Tab) {
  const current = await chrome.tabs.get(source.id);
  if (
    !current.active ||
    current.pendingUrl ||
    current.url !== source.url ||
    current.windowId !== source.windowId ||
    current.incognito !== source.incognito
  )
    throw Error("The active tab changed. Reopen the popup and try again.");
}

export async function excludePlaybackSite(source: Tab) {
  const url = webUrl(source.url);
  if (!url || source.incognito) return;
  await checkPopupSource(source);
  const exclude: SiteRule = {
    pattern: url.hostname,
    subdomains: false,
    mode: "exclude",
  };
  const { rules } = await readPlaybackSettings(activeEditor);
  const next = mergeRules(rules, [exclude]);
  if (next.length > maxSiteRules)
    throw Error("Remove a playback site rule before adding another.");
  await savePlaybackOptions(undefined, next);
}

export async function allowPlaybackSite(source: Tab) {
  const url = webUrl(source.url);
  if (!url || source.incognito) return false;
  const allow: SiteRule = {
    pattern: url.hostname,
    subdomains: false,
    mode: "allow",
  };
  if (!(await requestPlaybackAccess({ ...allow, pattern: url.origin })))
    throw Error("Website access was declined.");
  await checkPopupSource(source);
  const { rules } = await readPlaybackSettings(activeEditor);
  const next = mergeRules(
    rules.filter(
      (rule) =>
        !(
          rule.pattern === allow.pattern &&
          rule.mode === "exclude" &&
          !rule.subdomains
        ),
    ),
    [allow],
  );
  if (next.length > maxSiteRules)
    throw Error("Remove a playback site rule before adding another.");
  await savePlaybackOptions(undefined, next);
  const effective = await readPlaybackSettings();
  if (!pagePolicy(effective.settings, effective.rules, source.url))
    throw Error(
      "A matching exclusion still applies. Review the site rules in Playback Speed settings.",
    );
  return true;
}
import { requestPlaybackAccess } from "./options";
