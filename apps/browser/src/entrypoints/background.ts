import { registerChatHistory } from "../features/chatgpt-history/public";
import { registerKolRules } from "../platform/storage/kol-rules";
import { registerHomeDictation } from "../features/home-dictation/public";
import { registerPlaybackSpeed } from "../features/playback-speed/public";
import { registerSettingsProfiles } from "../platform/storage/settings-profiles";
import { defineBackground } from "wxt/utils/define-background";
import { registerRdpHelper } from "../features/rdp-download/public";
import { createBrowserPort } from "../platform/chrome/browser";
import { createWorker } from "../composition/worker";
import { registerShortcutHistory } from "../composition/shortcuts";
import { registerLinkRules } from "../features/link-rules/public";
import { registerMiddleClickSearch } from "../features/middle-click-search/public";
import { registerDomainWarning } from "../features/domain-warning/public";
import { registerTabActions } from "../features/tabs/public";
import {
  tryCenteredPalette,
  readPreferences,
  watchPreferences,
} from "../features/workspace/public";
import {
  allowUrlRuleNavigation,
  registerUrlRules,
} from "../features/url-rules/public";
import { registerSelectionHighlight } from "../features/selection-highlight/public";
import { registerChatgptActivity } from "../features/chatgpt-activity/public";
import { registerPageRules } from "../features/page-rules/public";
import { registerPinRules } from "../features/pin-rules/public";
import { registerBhSearch } from "../features/bh-search/public";
import { registerTabLoads } from "../features/tab-load/public";
import {
  registerAutomaticDarkReader,
  registerDarkReader,
} from "../features/dark-reader/public";
import { registerVideoSave } from "../features/video-save/public";
import { registerNativeDark } from "../features/native-dark/public";
import { registerVoiceNotes } from "../features/voice-notes/public";
import { registerMeeting } from "../features/meeting/public";

import { registerYouTubeAutoplay } from "../features/youtube-autoplay/public";
import {
  pagePerformance,
  registerRestoredTabs,
  residentMemory,
} from "../features/performance/public";
import { webmcp, registerWebmcpPanel } from "../features/webmcp/public";

import { registerWebsiteTime } from "../features/website-time/public";

export default defineBackground(() => {
  registerKolRules();
  const customNewTab =
    chrome.runtime.getManifest().chrome_url_overrides?.newtab === "newtab.html";
  const browser = createBrowserPort(chrome);
  registerRestoredTabs(browser);
  const loads = registerTabLoads(browser, allowUrlRuleNavigation);
  const worker = createWorker(browser, customNewTab, loads.open);
  worker.register();
  registerSettingsProfiles();
  registerMeeting(browser, worker.offscreen, (ok) =>
    worker.recordFeatureOutcome("meeting-notes", ok),
  );
  registerVoiceNotes((ok) => worker.recordFeatureOutcome("voice-notes", ok));
  registerShortcutHistory();
  registerRdpHelper();
  registerLinkRules(loads);
  registerMiddleClickSearch(loads);
  registerHomeDictation();
  registerPlaybackSpeed();
  registerDomainWarning();
  registerUrlRules(browser, loads);
  registerPageRules();
  registerPinRules(browser);
  registerBhSearch();
  registerDarkReader(worker.reportError);
  registerAutomaticDarkReader();
  registerNativeDark(worker.reportError);
  registerVideoSave();
  registerYouTubeAutoplay();
  pagePerformance.register();
  webmcp.register();
  registerWebmcpPanel();
  registerSelectionHighlight();
  registerChatgptActivity();
  registerChatHistory((tab) => tryCenteredPalette(browser, "chatgpt", tab));
  registerWebsiteTime();
  registerTabActions(
    async () => !(await readPreferences()).disabled.includes("Tabs"),
    (changed) => watchPreferences(changed, "disabled"),
    loads,
    residentMemory,
    worker.discardBatch,
  );
});
