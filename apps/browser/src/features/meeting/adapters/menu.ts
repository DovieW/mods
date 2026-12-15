import { optionalContextMenu } from "../../../platform/chrome/optional-context-menu";

export const meetingTabMenu = optionalContextMenu(
  "mods.meeting.menu",
  {
    id: "mods-transcribe-tab",
    title: "Transcribe audio from this tab",
    contexts: ["page"],
    documentUrlPatterns: ["https://*/*", "http://*/*"],
  },
  ["tabCapture", "nativeMessaging"],
);
