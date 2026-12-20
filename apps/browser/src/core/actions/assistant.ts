import { commands, type CommandId } from "./catalog";
import { CHATGPT_ATTACHMENT_COMMAND } from "../../contracts/chatgpt-screenshot";
import { chatgptMarkdownCommands } from "../../contracts/chatgpt-markdown";
import { COPY_PAGE_MARKDOWN } from "../../contracts/page-markdown";

type Target = "tab" | "window" | "all";
type CommandAccess = Target | "native";

// Every command is discoverable. Each command explicitly declares where it can run.
const assistantAccess = {
  "routine-1": "native",
  "routine-2": "native",
  "routine-3": "native",
  "repair-site-style": "native",
  "chat-history-1": "native",
  "chat-history-2": "native",
  "chat-history-3": "native",
  "open-assistant": "native",
  "toggle-side-panel": "native",
  "open-palette": "native",
  "open-performance": "window",
  "profile-current-tab": "tab",
  "save-bookmark": "native",
  "instant-bookmark": "tab",
  "open-bookmark": "native",
  "duplicate-tab": "tab",
  "discard-tabs": "tab",
  "discard-domain-tabs": "all",
  "discard-domain-and-subdomain-tabs": "all",
  "pin-tab": "tab",
  "go-incognito": "native",
  "open-tab-near": "tab",
  "add-tab-to-current-group": "tab",
  "open-tab-at-end": "tab",
  "move-tabs-left": "window",
  "move-tabs-right": "window",
  "move-tabs-to-front": "window",
  "move-tabs-to-back": "window",
  "move-tab-desktop-left": "all",
  "move-tab-desktop-right": "all",
  "switch-windows": "all",
  "toggle-collapse-groups": "window",
  "switch-to-last-tab": "native",
  "walk-recent-tabs": "native",
  "walk-recent-tabs-forward": "native",
  "copy-url": "tab",
  "page-images": "tab",
  "page-scripts": "tab",
  [COPY_PAGE_MARKDOWN]: "tab",
  "copy-screenshot": "tab",
  "copy-screenshot-plain": "tab",
  "copy-full-page-screenshot": "tab",
  "copy-full-page-fast": "tab",
  "copy-full-page-scroll": "tab",
  [CHATGPT_ATTACHMENT_COMMAND]: "native",
  [chatgptMarkdownCommands.copy]: "tab",
  [chatgptMarkdownCommands.download]: "tab",
  "move-tabs-to-window": "all",
  "toggle-site-dark": "native",
  "oryx-macro": "native",
  "open-mods-settings": "native",
  "open-chrome-settings": "native",
  "sort-tabs": "native",
  "move-all-groups": "window",
  "go-home": "tab",
  "cycle-tab-groups": "window",
  "playback-slower": "tab",
  "playback-faster": "tab",
  "playback-rewind": "tab",
  "playback-advance": "tab",
  "playback-reset": "tab",
  "playback-preferred": "tab",
  "toggle-tab-mono": "native",
  "mute-all-tabs": "all",
  "pause-all-tabs": "all",
} as const satisfies Record<CommandId, CommandAccess>;

export function assistantCommandAccess(id: string): CommandAccess | undefined {
  return Object.hasOwn(assistantAccess, id)
    ? assistantAccess[id as CommandId]
    : undefined;
}

export const assistantCommands = Object.entries(commands).map(
  ([id, { description: label, shortcutGroup: group }]) => ({
    id,
    label,
    group,
    access: assistantAccess[id as CommandId],
  }),
);
