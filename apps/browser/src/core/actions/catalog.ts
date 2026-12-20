import { CHATGPT_ATTACHMENT_COMMAND } from "../../contracts/chatgpt-screenshot";
import { chatgptMarkdownCommands } from "../../contracts/chatgpt-markdown";
import { COPY_PAGE_MARKDOWN } from "../../contracts/page-markdown";

export const commands = {
  "routine-1": { shortcutGroup: "MODS", description: "Run routine in slot 1" },
  "routine-2": { shortcutGroup: "MODS", description: "Run routine in slot 2" },
  "routine-3": { shortcutGroup: "MODS", description: "Run routine in slot 3" },
  "repair-site-style": {
    shortcutGroup: "MODS",
    description: "Repair dark mode with AI",
  },
  "chat-history-1": { shortcutGroup: "MODS", description: "AI Chat History 1" },
  "chat-history-2": { shortcutGroup: "MODS", description: "AI Chat History 2" },
  "chat-history-3": { shortcutGroup: "MODS", description: "AI Chat History 3" },
  "open-assistant": {
    shortcutGroup: "MODS",
    description: "Toggle AI Assistant side panel",
  },
  "toggle-side-panel": {
    shortcutGroup: "MODS",
    description: "Toggle Browser Mods side panel (suggested Ctrl+Shift+D)",
  },
  "open-palette": {
    shortcutGroup: "MODS",
    description: "Open Browser Mods command palette",
  },
  "open-performance": {
    shortcutGroup: "PERFORMANCE",
    description: "Open the performance dashboard",
  },
  "profile-current-tab": {
    shortcutGroup: "PERFORMANCE",
    description: "Profile the current tab",
  },
  "save-bookmark": {
    shortcutGroup: "BOOKMARKS",
    description: "Save the current page in a bookmark folder",
  },
  "instant-bookmark": {
    shortcutGroup: "BOOKMARKS",
    description: "Instant Bookmark · save to your chosen folder",
  },
  "open-bookmark": {
    shortcutGroup: "BOOKMARKS",
    description: "Find and open a bookmark",
  },
  "duplicate-tab": {
    shortcutGroup: "TABS",
    suggested_key: "Alt+Shift+D",
    description: "Duplicate tab(s)",
  },
  "discard-tabs": {
    shortcutGroup: "TABS",
    description: "Discard highlighted tab(s), keeping them open",
  },
  "discard-domain-tabs": {
    shortcutGroup: "TABS",
    description: "Discard every eligible tab on the current hostname",
  },
  "discard-domain-and-subdomain-tabs": {
    shortcutGroup: "TABS",
    description:
      "Discard every eligible tab on the current hostname and its subdomains",
  },
  "pin-tab": {
    shortcutGroup: "TABS",
    suggested_key: "Alt+Shift+P",
    description: "Pin tab(s)",
  },
  "go-incognito": {
    shortcutGroup: "NAVIGATION",
    suggested_key: "Alt+Shift+N",
    description: "Open the current tab(s) in incognito",
  },
  "open-tab-near": {
    shortcutGroup: "TABS",
    description: "Open tab near current and in same group",
  },
  "add-tab-to-current-group": {
    shortcutGroup: "GROUPS",
    description: "Open tab at the end of the current group",
  },
  "open-tab-at-end": {
    shortcutGroup: "TABS",
    description: "Open tab at the end of all tabs",
  },
  "move-tabs-left": {
    shortcutGroup: "TABS",
    description: "Move highlighted tab(s) left",
  },
  "move-tabs-right": {
    shortcutGroup: "TABS",
    description: "Move highlighted tab(s) right",
  },
  "move-tabs-to-front": {
    shortcutGroup: "TABS",
    description: "Move highlighted tab(s) to the front",
  },
  "move-tabs-to-back": {
    shortcutGroup: "TABS",
    description: "Move highlighted tab(s) to the back",
  },
  "move-tab-desktop-left": {
    shortcutGroup: "WINDOWS",
    description: "Move active tab to the desktop on the left",
  },
  "move-tab-desktop-right": {
    shortcutGroup: "WINDOWS",
    description: "Move active tab to the desktop on the right",
  },
  "switch-windows": {
    shortcutGroup: "WINDOWS",
    description: "Switch between windows",
  },
  "toggle-collapse-groups": {
    shortcutGroup: "GROUPS",
    description: "Toggle collapse all tab groups",
  },
  "switch-to-last-tab": {
    shortcutGroup: "TABS",
    description: "Switch to the last active tab",
  },
  "walk-recent-tabs": {
    shortcutGroup: "TABS",
    description: "Walk backward through recently used tabs (up to 32)",
  },
  "walk-recent-tabs-forward": {
    shortcutGroup: "TABS",
    description:
      "Walk forward toward newer tabs in the same recent-tab history",
  },
  "copy-url": {
    shortcutGroup: "CLIPBOARD",
    description: "Copy highlighted tab URLs to clipboard (one per line)",
  },
  "page-images": {
    shortcutGroup: "CLIPBOARD",
    description: "Page images",
    paletteOnly: true,
  },
  "page-scripts": {
    shortcutGroup: "MODS",
    description: "Page scripts",
    paletteOnly: true,
  },
  [COPY_PAGE_MARKDOWN]: {
    shortcutGroup: "CLIPBOARD",
    description: "Copy page as Markdown",
  },
  "copy-screenshot": {
    shortcutGroup: "CLIPBOARD",
    suggested_key: "Alt+S",
    description: "Copy a screenshot of the visible page with URL",
  },
  "copy-full-page-screenshot": {
    shortcutGroup: "CLIPBOARD",
    description: "Capture full page (suggested Alt+Shift+S)",
  },
  "copy-full-page-fast": {
    shortcutGroup: "CLIPBOARD",
    description: "Fast full-page capture",
    paletteOnly: true,
  },
  "copy-full-page-scroll": {
    shortcutGroup: "CLIPBOARD",
    description: "Scroll and stitch full page",
    paletteOnly: true,
  },
  "copy-screenshot-plain": {
    shortcutGroup: "CLIPBOARD",
    description: "Copy a screenshot of the visible page without URL",
  },
  [CHATGPT_ATTACHMENT_COMMAND]: {
    shortcutGroup: "CLIPBOARD",
    description: "Attach a screenshot to the last active ChatGPT conversation",
  },
  [chatgptMarkdownCommands.copy]: {
    shortcutGroup: "CLIPBOARD",
    description: "Copy ChatGPT conversation as Markdown",
  },
  [chatgptMarkdownCommands.download]: {
    shortcutGroup: "CLIPBOARD",
    description: "Download ChatGPT conversation as Markdown",
  },
  "move-tabs-to-window": {
    shortcutGroup: "WINDOWS",
    description: "Move highlighted tab(s) to different window (cycle)",
  },
  "toggle-site-dark": {
    shortcutGroup: "NAVIGATION",
    description: "Toggle dark mode for this site (suggested Alt+Shift+E)",
  },
  "oryx-macro": {
    shortcutGroup: "NAVIGATION",
    description: "Edit Oryx macro and delays",
  },
  "open-mods-settings": {
    shortcutGroup: "MODS",
    description: "Open Browser Mods settings (suggested Ctrl+.)",
  },
  "open-chrome-settings": {
    shortcutGroup: "NAVIGATION",
    description: "Open Chrome settings (suggested Ctrl+,)",
  },
  "sort-tabs": { shortcutGroup: "GROUPS", description: "Sort Tabs" },
  "move-all-groups": {
    shortcutGroup: "GROUPS",
    description: "Move all groups to front or back",
  },
  "go-home": {
    shortcutGroup: "NAVIGATION",
    description: "Navigate to the root/home of the current site",
  },
  "cycle-tab-groups": {
    shortcutGroup: "GROUPS",
    description: "Move highlighted tabs to the next group",
  },
  "playback-slower": {
    shortcutGroup: "MEDIA",
    description: "Decrease playback speed",
  },
  "playback-faster": {
    shortcutGroup: "MEDIA",
    description: "Increase playback speed",
  },
  "playback-rewind": {
    shortcutGroup: "MEDIA",
    description: "Seek playback backward",
  },
  "playback-advance": {
    shortcutGroup: "MEDIA",
    description: "Seek playback forward",
  },
  "playback-reset": {
    shortcutGroup: "MEDIA",
    description: "Reset playback speed to 1×",
  },
  "playback-preferred": {
    shortcutGroup: "MEDIA",
    description: "Toggle preferred playback speed",
  },
  "toggle-tab-mono": {
    shortcutGroup: "MEDIA",
    description: "Toggle mono audio for the current tab",
  },
  "mute-all-tabs": {
    shortcutGroup: "MEDIA",
    description: "Mute all tabs in this browsing mode",
  },
  "pause-all-tabs": {
    shortcutGroup: "MEDIA",
    description: "Pause media in all normal browser tabs",
  },
} as const;

export type CommandId = keyof typeof commands;

export function isAssignableCommand(id: string): id is CommandId {
  return (
    Object.hasOwn(commands, id) && !("paletteOnly" in commands[id as CommandId])
  );
}

// Chrome sorts by manifest command ID and uses it to remember assignments.
export function browserCommandId(
  id: string,
  group: (typeof commands)[CommandId]["shortcutGroup"],
): string {
  return `${group.toLowerCase()}-${id}`;
}

const internalIds = new Map(
  Object.entries(commands)
    .filter(([id]) => isAssignableCommand(id))
    .map(([id, { shortcutGroup }]) => [
      browserCommandId(id, shortcutGroup),
      id,
    ]),
);

export function internalCommandId(browserId: string): string {
  return internalIds.get(browserId) ?? browserId;
}
