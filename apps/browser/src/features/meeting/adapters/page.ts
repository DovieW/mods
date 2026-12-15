import { openModsSidebar } from "../../../platform/chrome/side-panel";
import { aiPermission } from "../../../platform/chrome/ai-helper";

type MeetingAction =
  "view" | "status" | "desktop" | "flush" | "stop" | "summarize" | "clear";

export function openMeetingPage() {
  return chrome.tabs.create({ url: chrome.runtime.getURL("meeting.html") });
}

export async function openMeetingSidebar() {
  const window = await chrome.windows.getCurrent();
  if (window.id === undefined || window.incognito)
    throw Error("Open Meeting notes in a regular Chrome window.");
  await openModsSidebar(chrome, { windowId: window.id }, "meeting");
}

export async function meetingAction(action: MeetingAction) {
  if (
    (action === "desktop" || action === "status") &&
    !(await chrome.permissions.request(aiPermission))
  )
    throw Error("Allow the desktop helper to connect to OpenAI.");
  const response: unknown = await chrome.runtime.sendMessage({
    type: "mods.meeting." + action,
  });
  if (
    response &&
    typeof response === "object" &&
    "ok" in response &&
    response.ok === true
  )
    return;
  throw Error(
    response &&
      typeof response === "object" &&
      "error" in response &&
      typeof response.error === "string"
      ? response.error
      : "Browser Mods couldn’t finish the meeting action.",
  );
}

export async function meetingIssue() {
  const error: unknown = (
    await chrome.storage.session.get("mods.meeting.issue")
  )["mods.meeting.issue"];
  return typeof error === "string" ? error : "";
}

export async function copyMeetingSummary(text: string) {
  await navigator.clipboard.writeText(text);
}
