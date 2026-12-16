import {
  editorProfile,
  readEditingProfile,
  hasProfiles,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { hostPermissionsOverlap } from "../../../core/rules/host-permissions";
import { registerOptionalPageLifecycle } from "../../../platform/chrome/optional-page-lifecycle";
import { isOptionsSender } from "../../../platform/chrome/options-sender";
import {
  highlightPatterns,
  hostPattern,
  parseHighlightSettings,
  type HighlightSettings,
} from "../domain/settings";
import { highlightGrantsKey, highlightKey, loadHighlight } from "./storage";

const id = "browser-mods-selection-highlight";

async function apply(settings: HighlightSettings, previous: string[]) {
  const desired = highlightPatterns(settings);
  const allow = await Promise.all(
    desired.map((origin) => chrome.permissions.contains({ origins: [origin] })),
  );
  const matches = desired.filter((_origin, index) => allow[index]).sort();
  const [installed] = await chrome.scripting.getRegisteredContentScripts({
    ids: [id],
  });
  if (matches.length) {
    const excludeMatches = settings.excluded.map(hostPattern).sort();
    const value = {
      id,
      matches,
      excludeMatches,
      allFrames: true,
      persistAcrossSessions: true,
      world: "ISOLATED" as const,
      runAt: "document_idle" as const,
      js: ["selection-highlight.js"],
      css: ["selection-highlight.css"],
    };
    if (!installed) await chrome.scripting.registerContentScripts([value]);
    else if (
      JSON.stringify(installed.matches?.toSorted()) !==
        JSON.stringify(matches) ||
      JSON.stringify((installed.excludeMatches ?? []).toSorted()) !==
        JSON.stringify(excludeMatches) ||
      installed.allFrames !== true ||
      installed.persistAcrossSessions === false ||
      installed.runAt !== value.runAt ||
      (installed.world ?? "ISOLATED") !== "ISOLATED" ||
      JSON.stringify(installed.js) !== JSON.stringify(value.js) ||
      JSON.stringify(installed.css) !== JSON.stringify(value.css)
    )
      await chrome.scripting.updateContentScripts([value]);
  } else if (installed)
    await chrome.scripting.unregisterContentScripts({ ids: [id] });
  if (JSON.stringify(matches) !== JSON.stringify(previous))
    await chrome.storage.local.set({ [highlightGrantsKey]: matches });
}

export function registerSelectionHighlight() {
  const queue = registerOptionalPageLifecycle({
    async reconcile(change) {
      const { settings, grants } = await loadHighlight();
      if (change.kind === "permission") {
        const watched = [...highlightPatterns(settings), ...grants];
        const relevant = change.origins.some((origin) =>
          watched.some((scope) => hostPermissionsOverlap(origin, scope)),
        );
        if (!relevant) return;
      }
      await apply(settings, grants);
    },
    onError() {
      console.error("Browser Mods: Could not update selection highlighting.");
    },
  });
  chrome.storage.local.onChanged.addListener((changes) => {
    if (highlightKey in changes)
      void hasProfiles()
        .then((active) => {
          if (active)
            return queue(async () => {
              const { settings, grants } = await loadHighlight();
              await apply(settings, grants);
            });
        })
        .catch(() => {});
  });
  chrome.runtime.onMessage.addListener((raw: unknown, sender, send) => {
    if (
      !isOptionsSender(sender) ||
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      raw.type !== "mods.selectionHighlight.save" ||
      !("settings" in raw)
    )
      return false;
    const next = parseHighlightSettings(raw.settings);
    if (!next) return false;
    void queue(async () => {
      return saveHighlight(next, editorProfile(sender.url));
    }).then(
      (grants) => {
        send({ ok: true, grants });
      },
      () => {
        send({ error: "Chrome could not apply selection highlighting." });
      },
    );
    return true;
  });
}

async function saveHighlight(next: HighlightSettings, edit?: string) {
  const { settings, grants } = await loadHighlight();
  if (await hasProfiles()) {
    await writeSettings("local", { [highlightKey]: next }, edit);
    return grants;
  }
  await chrome.storage.local.set({ [highlightKey]: next });
  try {
    await apply(next, grants);
  } catch (reason) {
    await chrome.storage.local.set({ [highlightKey]: settings });
    await apply(settings, (await loadHighlight()).grants).catch(() => {});
    throw reason;
  }
  return (await loadHighlight()).grants;
}
export async function highlightOnSite(host: string, allow: boolean) {
  const edit = (await readEditingProfile())?.id;
  const { settings } = await loadHighlight(edit);
  const hosts = new Set(settings.hosts),
    excluded = new Set(settings.excluded);
  if (allow) {
    excluded.delete(host);
    if (!settings.allSites) hosts.add(host);
  } else excluded.add(host);
  const next = parseHighlightSettings({
    ...settings,
    hosts: [...hosts],
    excluded: [...excluded],
  });
  if (!next) throw Error("Check highlight rule limit");
  await saveHighlight(next, edit);
}
