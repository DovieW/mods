import type { Command } from "../contracts/shortcuts";

// Shared with the popup and dependency-free tests.
export function formatShortcut(shortcut?: string) {
  return (shortcut || "")
    .split("+")
    .map(
      (key) =>
        (
          ({ MacCtrl: "Control", Command: "Cmd", Option: "Option" }) as Record<
            string,
            string
          >
        )[key] || key,
    )
    .join(" + ");
}
export function commandCategory(name: string) {
  if (
    name.startsWith("copy-") ||
    name === "toggle-site-dark" ||
    name === "oryx-macro" ||
    name === "open-mods-settings" ||
    name === "open-chrome-settings" ||
    name === "go-home"
  )
    return "Navigation";
  if (name === "open-performance" || name === "profile-current-tab")
    return "Performance";
  if (
    name.startsWith("playback-") ||
    name === "pause-all-tabs" ||
    name === "mute-all-tabs"
  )
    return "Media";
  if (name.includes("window")) return "Windows";
  if (name.includes("group")) return "Groups";
  return "Tabs";
}
export function matchesCommand(command: Command, query: string) {
  return `${command.description} ${command.name} ${command.shortcut || ""} ${commandCategory(command.name)}`
    .toLowerCase()
    .includes(query.trim().toLowerCase());
}

export function shortCommandLabel(command: Command) {
  const labels: Record<string, string> = {
    "duplicate-tab": "Duplicate tabs",
    "discard-tabs": "Discard tabs",
    "discard-domain-tabs": "Discard all tabs on this domain",
    "discard-domain-and-subdomain-tabs":
      "Discard all tabs on this domain and subdomains",
    "save-bookmark": "Save bookmark",
    "open-bookmark": "Open bookmark",
    "pin-tab": "Pin / unpin tabs",
    "go-incognito": "Open in incognito",
    "open-tab-near": "New tab nearby",
    "add-tab-to-current-group": "New tab in group",
    "open-tab-at-end": "New tab at end",
    "move-tabs-left": "Move left",
    "move-tabs-right": "Move right",
    "move-tabs-to-front": "Move to front",
    "move-tabs-to-back": "Move to back",
    "switch-windows": "Next window",
    "move-tabs-to-window": "Move to next window",
    "toggle-collapse-groups": "Collapse / expand groups",
    "switch-to-last-tab": "Last active tab",
    "walk-recent-tabs": "Older recent tab",
    "walk-recent-tabs-forward": "Newer recent tab",
    "copy-url": "Copy links",
    "copy-screenshot": "Copy screenshot with URL",
    "copy-screenshot-plain": "Copy screenshot without URL",
    "copy-screenshot-to-chatgpt": "Attach screenshot to ChatGPT",
    "toggle-site-dark":
      "Toggle dark mode for this site (suggested Alt+Shift+E)",
    "oryx-macro": "Edit Oryx macro and delays",
    "open-mods-settings": "Open Browser Mods settings",
    "open-chrome-settings": "Open Chrome settings",
    "sort-tabs": "Sort Tabs",
    "move-all-groups": "Groups to front / back",
    "go-home": "Site home",
    "cycle-tab-groups": "Move to next group",
    "mute-all-tabs": "Mute all tabs",
    "pause-all-tabs": "Pause all media",
  };
  return labels[command.name] || command.description;
}
