import { commands } from "../../../core/actions/catalog";
import { readEditingProfile } from "../../../platform/storage/settings-profiles";
import { recentActionLog } from "../../../platform/chrome/read-action-log";
import {
  aiProviderOrigin,
  assistantBase,
  readAiProviderProfile,
} from "../../ai-provider/public-settings";
import { bhSearch } from "../../bh-search/public";
import { activityOptions } from "../../chatgpt-activity/public";
import { automaticDarkReaderEnabled } from "../../dark-reader/public";
import { rootDomainEnabled } from "../../domain-copy/public";
import { readDomainWarningSettings } from "../../domain-warning/public";
import { readRouting } from "../../link-rules/public";
import { readMeeting, readMeetingPreferences } from "../../meeting/public";
import { readSearchSettings } from "../../middle-click-search/public";
import { readNativeThemeRules } from "../../native-dark/public";
import { readRuleSettings } from "../../page-rules/public";
import { pagePerformance } from "../../performance/public";
import { loadPinRules } from "../../pin-rules/public";
import { readPlaybackSettings } from "../../playback-speed/public";
import { loadRdpPreferences } from "../../rdp-download/public";
import { loadHighlight } from "../../selection-highlight/public";
import { getLoadSettings } from "../../tab-load/public";
import { createTabSettings } from "../../tabs/public";
import { loadUrlRules } from "../../url-rules/public";
import { videoMenu } from "../../video-save/public";
import { voiceEnabled } from "../../voice-notes/public";
import { webmcp } from "../../webmcp/public";
import {
  readPreferences,
  readScreenshotLabelStyle,
  type SettingsPage,
} from "../../workspace/public";
import { youtubeAutoplay } from "../../youtube-autoplay/public";
import { publicUrl } from "./scope";

export const featureSettings: Partial<
  Record<SettingsPage, () => Promise<unknown>>
> = {
  "Tab switching": async () => {
    const [tabSwitching, { disabled }] = await Promise.all([
      createTabSettings(chrome.storage).readTabSettings(),
      readPreferences(),
    ]);
    return { ...tabSwitching, disabledFeatureGroups: disabled };
  },
  Screenshots: async () => {
    const [
      {
        fullPageMode,
        fullPageOutput,
        chatgptCopyClipboard,
        chatgptActivitySeconds,
      },
      label,
    ] = await Promise.all([readPreferences(), readScreenshotLabelStyle()]);
    return {
      fullPageMode,
      fullPageOutput,
      chatgptCopyClipboard,
      chatgptActivitySeconds,
      label,
    };
  },
  "Quick Bookmark": async () => ({
    searchIncludesUrls: (await readPreferences()).bookmarkSearchUrls,
    allowed: await chrome.permissions.contains({ permissions: ["bookmarks"] }),
  }),
  "Media controls": async () => ({
    backgroundAutoplay: await youtubeAutoplay.read(),
  }),
  "Playback Speed": async () => {
    const { settings, rules } = await readPlaybackSettings();
    return { ...settings, rules: rules.slice(0, 24), totalRules: rules.length };
  },
  "Video saving": async () => ({ menuEnabled: await videoMenu.enabled() }),
  "Voice note transcripts": async () => ({
    whatsapp: await voiceEnabled("whatsapp"),
    googleMessages: await voiceEnabled("messages"),
  }),
  Meetings: async () => {
    const [prefs, meeting] = await Promise.all([
      readMeetingPreferences(),
      readMeeting(),
    ]);
    return {
      ...prefs,
      phase: meeting?.phase ?? "idle",
      source: meeting?.source,
      started: meeting?.started,
    };
  },
  "RDP download helper": async () => {
    const prefs = await loadRdpPreferences();
    return {
      enabled: prefs.enabled,
      portalConfigured: !!prefs.portal,
      autoDownload: prefs.autoDownload !== false,
      downloadAfterFlow: prefs.downloadAfterFlow !== false,
      pauseDownloadWhenInactive: prefs.pauseDownloadWhenInactive !== false,
      nativeAutofill: prefs.nativeAutofill === true,
      preferSecurityKey: prefs.preferSecurityKey === true,
    };
  },
  Performance: async () => {
    const [loading, pageAlerts] = await Promise.all([
      getLoadSettings(),
      pagePerformance.read(),
    ]);
    return { loading, pageAlerts };
  },
  "Link opening rules": async () => {
    const { rules, background, grants } = await readRouting();
    return { ruleCount: rules.length, siteGrantCount: grants.size, background };
  },
  "URL rules": async () => {
    const rules = await loadUrlRules();
    return rules.slice(0, 24).map(({ kind, scope, enabled, source }) => ({
      kind,
      scope,
      enabled,
      source: scope === "domain" ? source : publicUrl(source),
    }));
  },
  "Pin rules": async () => {
    const rules = await loadPinRules();
    return {
      totalRules: rules.length,
      enabledRules: rules.filter(({ enabled }) => enabled).length,
    };
  },
  "Page rules": async () => {
    const { rules, active, pending, markLinks } = await readRuleSettings();
    return {
      savedRules: rules.length,
      activeRules: active.length,
      pending,
      markLinks,
    };
  },
  "Copy root domain": async () => ({ menuEnabled: await rootDomainEnabled() }),
  "Dark mode": async () => {
    const [automatic, native] = await Promise.all([
      automaticDarkReaderEnabled(),
      readNativeThemeRules(),
    ]);
    return {
      automatic,
      nativeRules: native.length,
      grantedNativeRules: native.filter(({ granted }) => granted).length,
    };
  },
  "B&H search": async () => ({ menuEnabled: await bhSearch.enabled() }),
  "WebMCP inspector": () => webmcp.read(),
  "Selection highlighting": async () => {
    const { settings, grants } = await loadHighlight();
    return { enabled: settings.enabled, siteGrantCount: grants.length };
  },
  "AI Chat History": async () =>
    (await import("../../chatgpt-history/public")).historySummary(),
  "Browser Sync": async () => ({
    bytesUsed: await chrome.storage.sync.getBytesInUse(null),
    capacity: chrome.storage.sync.QUOTA_BYTES,
  }),
  "ChatGPT tabs": () => activityOptions.read(),
  "Middle-click search": async () => {
    const { enabled } = await readSearchSettings();
    return { enabled };
  },
  "Unicode domain warning": async () => {
    const { enabled } = await readDomainWarningSettings();
    return { enabled };
  },
  "Keyboard shortcuts": async () => {
    const shortcuts = await chrome.commands.getAll();
    const assigned = shortcuts.filter(({ shortcut }) => !!shortcut);
    return { totalActions: Object.keys(commands).length, assigned };
  },
  "Toolbar popup": async () => {
    const { popupWidth, popupItems, popupModes } = await readPreferences();
    return { width: popupWidth, items: popupItems, modes: popupModes };
  },
  "Command palette": async () => {
    const {
      layout,
      placement,
      paletteSort,
      searchMode,
      includeDisabled,
      hidden,
      order,
    } = await readPreferences();
    return {
      layout,
      placement,
      search: searchMode,
      paletteSort,
      includeDisabled,
      hidden,
      order,
    };
  },
  "AI provider": async () => {
    const { settings } = await readAiProviderProfile();
    const { provider, api, model, tier, effort } = settings;
    return {
      provider,
      api,
      model,
      tier,
      effort,
      accessGranted: await chrome.permissions.contains({
        origins: [aiProviderOrigin(assistantBase(settings))],
      }),
    };
  },
  Profiles: async () => {
    const editing = await readEditingProfile();
    return {
      editing: editing ? { name: editing.name, shared: editing.shared } : null,
    };
  },
  Logs: async () => {
    const entries = await recentActionLog();
    return {
      entries: entries.length,
      failures: entries.filter(({ level }) => level === "error").length,
      latestAt: entries[0]?.at,
    };
  },
  Permissions: async () => {
    const { origins, permissions } = await chrome.permissions.getAll();
    return { siteGrantCount: origins?.length ?? 0, permissions };
  },
};
