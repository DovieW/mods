export const captureModes = ["auto", "fast", "scroll"] as const;
export const captureOutputs = ["actions", "quiet", "editor"] as const;
export type CaptureMode = (typeof captureModes)[number];
export type CaptureOutput = (typeof captureOutputs)[number];

export const fullPagePopupKey = "mods.full-page.popup";
export const fullPageCropPage = "crop-screenshot.html";
export type CropBox = { x: number; y: number; width: number; height: number };

export type CapturePanel = {
  seconds?: number;
  detail?: string;
  id: string;
  status: string;
  phase: "progress" | "ready" | "retry" | "error";
};

export const limits = {
  clipboardPixels: 24_000_000,
  clipboardBytes: 16 * 1024 ** 2,
  canvasSide: 16_384,
  capturePixels: 120_000_000,
  captureBytes: 96 * 1024 ** 2,
  stripPixels: 8_000_000,
  retentionMs: 15 * 60_000,
} as const;
