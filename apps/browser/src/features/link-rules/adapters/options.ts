import {
  editorProfile,
  settingChanges,
} from "../../../platform/storage/settings-profiles";
import {
  gmailProtectedDestination,
  groupModes,
  modes,
  pinModes,
  placements,
  rulesForPage,
  selectRule,
  sourcePattern,
  type LinkRuleDraft,
} from "../domain/rules";
import { backgroundGrant, backgroundPatterns } from "../domain/background";
import {
  backgroundKey,
  grantsKey,
  readRouting,
  resolveGrants,
  rulesKey,
} from "./storage";

async function change(message: Record<string, unknown>) {
  const result: unknown = await chrome.runtime.sendMessage(message);
  if (
    result &&
    typeof result === "object" &&
    "ok" in result &&
    result.ok === true
  )
    return;
  throw Error(
    result &&
      typeof result === "object" &&
      "error" in result &&
      typeof result.error === "string"
      ? result.error
      : "Could not update link opening rules.",
  );
}

export const linkRulesOptions = {
  read: () => readRouting(editorProfile()),
  watch(update: () => void) {
    const listener = (
      raw: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      const changes = settingChanges(raw, area, "local", true);
      if (
        area === "local" &&
        (rulesKey in changes ||
          grantsKey in changes ||
          backgroundKey in changes)
      )
        update();
    };
    chrome.storage.onChanged.addListener(listener);
    return () => {
      chrome.storage.onChanged.removeListener(listener);
    };
  },
  requestAccess: (draft: LinkRuleDraft) =>
    chrome.permissions.request({ origins: [sourcePattern(draft)] }),
  save: (id: string | null, draft: LinkRuleDraft) =>
    change({ type: "mods.linkRules.save", id, draft }),
  remove: (id: string) => change({ type: "mods.linkRules.remove", id }),
  requestBackgroundAccess: (origin: string) =>
    chrome.permissions.request({ origins: [origin] }),
  saveBackground: (
    update:
      | { enabled: boolean }
      | { host: string; mode: boolean | null; returnFocus?: boolean },
  ) => change({ type: "mods.linkRules.background", change: update }),
};

export type LinkGesture = "link" | "new-tab" | "modified";

export async function previewLinkRules(
  source: URL,
  address: URL,
  gesture: LinkGesture,
) {
  if (gesture === "modified")
    return { behavior: "Chrome handles the modifier or middle click." };
  const destination = gmailProtectedDestination(source, address) ?? address;
  const normalNewTab = "Open a new tab using Chrome’s normal behavior";
  if (
    destination.hash &&
    destination.href.split("#", 1)[0] === source.href.split("#", 1)[0]
  )
    return gesture === "new-tab"
      ? { behavior: normalNewTab }
      : { behavior: "Stay on the same document.", sameDocument: true };

  const { rules, background } = await readRouting();
  const grants = new Set(await resolveGrants(rules, background));
  const candidate = (granted: ReadonlySet<string>) =>
    selectRule(rulesForPage(rules, granted, source), source, destination);
  const choice = candidate(grants);
  const expected = candidate(new Set(rules.map(sourcePattern)));
  const inactive =
    expected && expected !== choice ? expected.destination : undefined;
  const explicitBackground = gesture === "new-tab" && !choice;
  const backgroundActive =
    explicitBackground && backgroundGrant(background, grants, source);
  const backgroundExpected =
    explicitBackground &&
    backgroundGrant(
      background,
      new Set(backgroundPatterns(background)),
      source,
    );
  const missing =
    inactive ??
    (backgroundExpected && !backgroundActive ? source.hostname : undefined);
  if (choice) {
    const { mode, placement, pin, group } = choice;
    return {
      behavior: modes[mode],
      opensInCurrentTab: mode === "current",
      detail:
        mode === "current"
          ? undefined
          : [placements[placement], pinModes[pin], groupModes[group]].join(
              " · ",
            ),
      missing,
    };
  }
  return {
    opensInCurrentTab: gesture === "link",
    behavior: backgroundActive
      ? "New tab in the background"
      : gesture === "new-tab"
        ? normalNewTab
        : "Open in the current tab",
    missing,
  };
}
