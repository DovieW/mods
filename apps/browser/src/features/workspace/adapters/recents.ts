import {
  editorProfile,
  settingChanges,
} from "../../../platform/storage/settings-profiles";
import { profileStateKey } from "../../../core/settings-profiles/model";
import {
  isSettingsPage,
  currentSettingsName,
  optionsRoute,
  type SettingsPage,
} from "../domain/settings-catalog";

// Match saved keys, never values. Only observe edits in the Options UI.
// Profile edits can arrive as individual keys or a single profile projection.
const owners: Partial<Record<SettingsPage, RegExp>> = {
  Routines: /^mods\.routines\.v1$/,
  "Tab switching": /^tabSwitchingV1-/,
  "Sort Tabs": /^mods\.sortTabs\.local$/,
  Screenshots: /^mods\.(ui\.v1\.(screenshot|fullPage)|chatgptScreenshot)/,
  "Quick Bookmark": /^mods\.(instantBookmark|ui\.v1\.bookmarkSearchUrls)/,
  "Media controls": /^mods\.(pageObserver\.youtube|youtubeAutoplay)/,
  "Playback Speed": /^mods\.playbackSpeed\.(v1|rules)/,
  "Video saving": /^mods\.videoMenu/,
  "Voice note transcripts": /^mods\.voiceNotes\.enabled/,
  Meetings: /^mods\.meeting\.(menu|preferences|mic|engine)/,
  "RDP download helper": /^mods\.rdp\.preferences/,
  Performance:
    /^mods\.(performance\.(trackTabs|duration)|pauseRestoredTabs|pageObserver\.page-performance|tabLoad\.v1)/,
  "Website time": /^mods\.websiteTime\.enabled/,
  "Tab Discarder": /^mods\.tabs\.autoDiscard\.v1$/,
  "Link opening rules": /^mods\.linkRules/,
  "URL rules": /^mods\.urlRules/,
  "Pin rules": /^mods\.pinRules/,
  "Extension manager": /^mods\.manager\.(protected|profile)/,
  "New Tab": /^(mods\.newTab|new-tab-background)/,
  "Remote Send": /^mods\.homeDictation/,
  "Page rules": /^mods\.(pageRules|scriptExplanations|device\.explanations)/,
  "Copy root domain": /^mods\.copyRootDomain/,
  "Dark mode": /^mods\.(autoDark|nativeDark|darkReaderMenu|darkAssistMenu)/,
  "B&H search": /^mods\.bhSearch/,
  "WebMCP inspector": /^mods\.(webmcp\.muted|pageObserver\.webmcp)/,
  "Selection highlighting": /^mods\.selectionHighlight/,
  "AI Chat History": /^mods\.chatHistory\.(enabled|options)/,
  "ChatGPT tabs": /^mods\.chatgptActivity/,
  "Middle-click search": /^mods\.middleClickSearch/,
  "Unicode domain warning": /^mods\.domainWarning/,
  "Desktop Mods": /^mods\.device\.suggestions/,
  "AI Assistant":
    /^mods\.assistant\.(controls|codex\.localhost|dictation\.model)/,
  "AI provider": /^mods\.(scriptExplanationKey|aiProvider|scriptExplanations)/,
  "Toolbar popup": /^mods\.ui\.v1\.(popup|layout|pins|sections)/,
  "Command palette":
    /^mods\.ui\.v1\.(palette|searchMode|placement|includeDisabled|order|hidden)/,
  Overlays: /^mods\.(overlayTimes|playbackSpeed\.(v1|rules))/,
};
export function watchConfigured(update: (pages: SettingsPage[]) => void) {
  if (chrome.extension.inIncognitoContext) return () => {};
  const key = "mods.ui.recentConfiguration.v1." + (editorProfile() ?? "active");
  function read() {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (Array.isArray(stored))
        return [
          ...new Set(
            (stored as unknown[])
              .filter((v): v is string => typeof v === "string")
              .map(currentSettingsName),
          ),
        ]
          .filter(isSettingsPage)
          .slice(0, 12);
    } catch {
      /* Storage can be blocked. */
    }
    return [];
  }
  let editing: SettingsPage | undefined;
  function interacted(event: Event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const page = optionsRoute(location.hash).page;
    if (
      isSettingsPage(page) &&
      target.closest("main, [role=listbox], [role=dialog]") &&
      !target.closest(".settings-page-title,a")
    )
      editing = page;
    else if (target.closest(".favorite-toggle")) editing = undefined;
  }
  function changed(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) {
    if (!editing || (area !== "local" && area !== "sync")) return;
    const page = editing;
    const keys = Object.keys(settingChanges(changes, area, area, true));
    if (
      !keys.some(
        (k) =>
          owners[page]?.test(k) ||
          (page === "Profiles" && k === profileStateKey) ||
          k === "mods.ui.v1.disabled",
      )
    )
      return;
    editing = undefined;
    const pages = [page, ...read().filter((p) => p !== page)].slice(0, 12);
    try {
      localStorage.setItem(key, JSON.stringify(pages));
    } catch {
      /* Keep the in-memory result available. */
    }
    update(pages);
  }
  const controller = new AbortController();
  window.addEventListener(
    "hashchange",
    () => {
      editing = undefined;
    },
    { signal: controller.signal },
  );
  for (const name of ["input", "change", "click", "submit"])
    document.addEventListener(name, interacted, {
      capture: true,
      signal: controller.signal,
    });
  window.addEventListener(
    "storage",
    (event) => {
      if (event.key === key || event.key === null) update(read());
    },
    { signal: controller.signal },
  );
  chrome.storage.onChanged.addListener(changed);
  update(read());
  return () => {
    controller.abort();
    chrome.storage.onChanged.removeListener(changed);
  };
}
