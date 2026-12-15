import type { Mark } from "../../../contracts/full-page-messages";
import type { CropBox } from "../../../contracts/full-page-screenshot";

export type Reply = {
  ready?: boolean;
  status: string;
  copyPath?: boolean;
  printDialog?: boolean;
};

export async function screenshotAction(
  id: string,
  action: string,
  crop?: CropBox,
  marks?: Mark[],
): Promise<Reply> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: "mods.full-page",
    id,
    action,
    crop,
    marks,
  });
  if (
    !response ||
    typeof response !== "object" ||
    !("status" in response) ||
    typeof response.status !== "string"
  )
    throw Error("The screenshot action could not be completed.");
  return {
    status: response.status,
    ready: "ready" in response && response.ready === true,
    copyPath: "copyPath" in response && response.copyPath === true,
    printDialog: "printDialog" in response && response.printDialog === true,
  };
}

const downloadsPermission: chrome.permissions.Permissions = {
  permissions: ["downloads"],
};
export function hasScreenshotDownloads() {
  return chrome.permissions.contains(downloadsPermission);
}
export function allowScreenshotDownloads() {
  return chrome.permissions.request(downloadsPermission);
}
