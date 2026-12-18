import { defaultOverlaySeconds } from "../../contracts/overlay";
export const noticeKey = "mods.overlayTimes.v1";
export const noticeLabels = {
  markdown: "Page Markdown copy options",
  capture: "Full-page screenshot actions",
  captureError: "Capture errors and retry",
  dark: "Dark mode applied",
  slow: "Slow tab warning",
  tools: "WebMCP tools available",
};
export type NoticeType = keyof typeof noticeLabels;
export function noticeTime(value: unknown, type: NoticeType) {
  const time: unknown =
    value && typeof value === "object" ? Reflect.get(value, type) : undefined;
  return typeof time === "number" &&
    Number.isFinite(time) &&
    time >= 0 &&
    time <= 120
    ? time
    : defaultOverlaySeconds;
}
export async function readNoticeTime(type: NoticeType) {
  return noticeTime(
    (await chrome.storage.local.get(noticeKey))[noticeKey],
    type,
  );
}
