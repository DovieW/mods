import {
  playbackRulesKey,
  playbackSettingsKey,
} from "../../../contracts/playback-speed";
import { readPreferences, watchPreferences } from "../../workspace/public";
import { equalProfileSettings } from "../../../core/settings-profiles/model";
import { grantedAt, ruleOrigins, webOrigins, webUrl } from "../domain/settings";
import {
  configKey,
  readPlaybackSettings,
  tabNavigatedMessage,
  tabUrlMessage,
  topNavigatedMessage,
  type PlaybackConfig,
} from "./config";

const scriptId = "browser-mods-playback-speed";
const file = "playback-speed.js";

function registeredOrigins(origins: string[]) {
  if (origins.includes("<all_urls>") || origins.includes("*://*/*"))
    return webOrigins;
  return origins
    .filter((origin) => /^(https?|\*):\/\/[^/]+\/\*$/.test(origin))
    .sort();
}

export function registerPlaybackSpeed() {
  let queue = Promise.resolve();
  async function reconcile(reinject: boolean) {
    const [{ settings, rules }, permissions, preferences] = await Promise.all([
      readPlaybackSettings(),
      chrome.permissions.getAll(),
      readPreferences(),
    ]);
    const enabled = settings.enabled && !preferences.disabled.includes("Media");
    const granted = registeredOrigins(permissions.origins ?? []);
    const usable =
      settings.mode === "blacklist" ||
      rules.some(
        (rule) =>
          !rule.disabled &&
          rule.mode === "allow" &&
          ruleOrigins(rule).some((origin) =>
            grantedAt(
              granted,
              origin.replace("://*.", "://").replace(/\/\*$/, "/"),
            ),
          ),
      );
    const origins = enabled && usable ? granted : [];
    const config: PlaybackConfig = {
      settings: { ...settings, enabled },
      rules,
      origins,
    };
    const [existing, scripts] = await Promise.all([
      chrome.storage.local.get(configKey),
      chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] }),
    ]);
    if (!equalProfileSettings(existing[configKey], config))
      await chrome.storage.local.set({ [configKey]: config });

    const registered = scripts[0];
    const changed =
      (registered && registered.runAt !== "document_start") ||
      !equalProfileSettings(
        registered?.matches?.toSorted() ?? [],
        origins.toSorted(),
      );
    if (registered && changed)
      await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
    if (origins.length && changed)
      await chrome.scripting.registerContentScripts([
        {
          id: scriptId,
          matches: origins,
          js: [file],
          allFrames: true,
          runAt: "document_start",
        },
      ]);
    if (!origins.length || (!changed && !reinject)) return;
    // Permissions can also cover a child frame on a tab whose top origin
    // is inaccessible. Attempt live adoption only on granted top-level tabs.
    const tabs = await chrome.tabs.query({ url: origins });
    for (let index = 0; index < tabs.length; index += 16) {
      await Promise.allSettled(
        tabs.slice(index, index + 16).map(async (tab) => {
          if (
            tab.id === undefined ||
            tab.discarded ||
            tab.frozen ||
            tab.pendingUrl
          )
            return;
          const target = { tabId: tab.id };
          await chrome.scripting
            .executeScript({
              target: { ...target, allFrames: true },
              files: [file],
            })
            .catch(() =>
              chrome.scripting.executeScript({ target, files: [file] }),
            );
        }),
      );
    }
  }

  function update(reinject = false) {
    queue = queue.then(() => reconcile(reinject)).catch(() => {});
  }

  chrome.runtime.onInstalled.addListener(() => {
    update(true);
  });
  chrome.runtime.onStartup.addListener(() => {
    update();
  });
  chrome.permissions.onAdded.addListener(({ origins }) => {
    if (origins?.length) update();
  });
  chrome.permissions.onRemoved.addListener(({ origins }) => {
    if (origins?.length) update();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      area === "local" &&
      (playbackSettingsKey in changes || playbackRulesKey in changes)
    )
      update();
  });
  watchPreferences(() => {
    update();
  }, "disabled");

  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      sender.id !== chrome.runtime.id ||
      sender.tab?.id === undefined ||
      !sender.url ||
      !webUrl(sender.url)
    )
      return false;
    if (
      message.type === topNavigatedMessage &&
      sender.frameId === 0 &&
      sender.tab.url === sender.url
    ) {
      void chrome.tabs
        .sendMessage(sender.tab.id, { type: tabNavigatedMessage })
        .catch(() => {});
    }
    if (message.type === tabUrlMessage && sender.frameId) {
      // sender.tab.url is Chrome's top-level tab context, even for child scripts.
      respond(sender.tab.pendingUrl ? undefined : sender.tab.url);
    }
    return false;
  });
}
