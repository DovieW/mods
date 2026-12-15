export const PERFORMANCE_PAGE = "performance.html";
export const PAUSE_RESTORED_TABS_KEY = "mods.pauseRestoredTabs.v1";
export const PAUSED_TAB_HASH_PREFIX = "#mods-paused:";
export const PAUSED_TAB_ADDRESS_MESSAGE = "mods.performance.pausedTab.address";
export const PROFILE_KEY = "mods.performance.profile";
export const PROFILE_DURATION_KEY = "mods.performance.duration";
export const TAB_TRACKING_KEY = "mods.performance.trackTabs";
export const TAB_EVENT_PREFIX = "mods.performance.events.";
export const HOUR_MS = 3_600_000;
export const HISTORY_MS = 7 * 24 * HOUR_MS;

export type Sample = {
  at: number;
  systemCpu: number | null;
  chromeCpu: number | null;
  ramAvailable: number;
  ramTotal: number;
  swapUsed: number;
  swapTotal: number;
  commitUsed: number | null;
  commitLimit: number | null;
  pagefilePercent: number | null;
  chromeResident: number | null;
  chromePrivate: number | null;
  chromeReadPerSec: number | null;
  chromeWritePerSec: number | null;
  chromeProcesses: number;
  cpuPressure: number | null;
  memoryPressure: number | null;
};

export type RecorderSettings = {
  mode: "off" | "recording" | "paused";
  mute: boolean;
  systemCpu: boolean;
  chromeCpu: boolean;
  lowRam: boolean;
  systemThreshold: number;
  chromeThreshold: number;
  ramThreshold: number;
};

export type Recorder = {
  protocol: 1;
  version: string;
  running: boolean;
  platform: "linux" | "windows";
  settings: RecorderSettings;
  latest: Sample | null;
  notification: { at: number; ok: boolean } | null;
};

export type TabEvent = {
  at: number;
  discarded: number;
  reactivated: number;
  confirmed: number;
};

export type ProfileMetrics = {
  elapsed: number;
  navigation: { response: number; dom: number; load: number } | null;
  firstPaint: number | null;
  firstContentfulPaint: number | null;
  largestContentfulPaint: number | null;
  layoutShift: number | null;
  longTasks: number | null;
  longTaskMs: number | null;
  slowestTask: number | null;
  inputCount: number | null;
  slowestInput: number | null;
};

export type Profile = {
  token: string;
  tabId: number;
  documentId?: string;
  started: number;
  seconds: number;
  ended?: "completed" | "navigation" | "closed" | "stopped";
  metrics?: ProfileMetrics;
};

export function profileDuration(value: unknown) {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 5 &&
    value <= 120
    ? value
    : 30;
}
