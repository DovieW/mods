import {
  editorProfile,
  readSettings,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { CHATGPT_ORIGINS } from "../../../contracts/chatgpt-screenshot";
import { desktopCommand, desktopPermission } from "./desktop";

export const enabledKey = "mods.chatgptScreenshot.enabled";
export const scopeKey = "mods.chatgptScreenshot.scope";
export const activityKey = "mods.chatgptScreenshot.activity";
export const desktopKey = "mods.chatgptScreenshot.desktop";
const chatgptAccess = { origins: CHATGPT_ORIGINS };

export async function chatgptAttachmentEnabled() {
  return (
    (await readSettings("local", enabledKey, editorProfile()))[enabledKey] ===
    true
  );
}

export async function canAttach() {
  return (
    (await chatgptAttachmentEnabled()) &&
    (await chrome.permissions.contains(chatgptAccess))
  );
}

export async function setChatgptAccess(enabled: boolean) {
  if (enabled && !(await chrome.permissions.request(chatgptAccess)))
    throw Error("ChatGPT site access was declined.");
  await writeSettings("local", { [enabledKey]: enabled });
}

export async function browserKeyboardAccess() {
  if ((await chrome.runtime.getPlatformInfo()).os === "linux")
    return chrome.permissions.contains(desktopPermission);
}

export async function allowBrowserKeyboard() {
  if (!(await chrome.permissions.request(desktopPermission)))
    throw Error("Desktop helper access was declined.");
}

export async function desktopSelected() {
  return (
    (await readSettings("local", desktopKey, editorProfile()))[desktopKey] ===
    true
  );
}

export async function selectDesktop(enabled: boolean) {
  if (enabled) {
    await allowBrowserKeyboard();
    const status = await desktopCommand({ action: "chatgpt-status" });
    if (!status.ok) {
      if (status.error === "chatgpt_desktop_access")
        throw Error(
          "Chrome did not grant desktop helper access. Reload this settings page and try again.",
        );
      if (status.error === "chatgpt_desktop_host")
        throw Error("Chrome could not find the registered desktop helper.");
      if (status.error === "chatgpt_desktop_input")
        throw Error("The Kubuntu keyboard input service is unavailable.");
      throw Error("Chrome could not connect to the desktop helper.");
    }
    if (!status.canCompare) throw Error("Update the desktop helper to 0.4.1.");
  }
  await writeSettings("local", { [desktopKey]: enabled });
}

export const terminalKey = "mods.chatgptScreenshot.terminal";

export async function terminalSelected() {
  return (
    (await readSettings("local", terminalKey, editorProfile()))[terminalKey] ===
    true
  );
}

export async function selectTerminal(enabled: boolean) {
  if (enabled) {
    await allowBrowserKeyboard();
    const status = await desktopCommand({
      action: "terminal-track",
    });
    if (!status.ok)
      throw Error(
        "Terminal paste requires desktop helper 0.4.5 and the keyboard input service on Kubuntu.",
      );
  }
  await writeSettings("local", { [terminalKey]: enabled });
}
