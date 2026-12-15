import { commands } from "./catalog";
import { commandErrorCode } from "./errors";

export const actionLogKey = "mods.actionLog.v1";
const actionLogRetention = 7 * 24 * 60 * 60 * 1000;
export const actionLogLimit = 200;

export type ActionLogEntry = {
  at: number;
  action: string;
  source?: "assistant";
} & ({ level: "info" } | { level: "error"; code: string });

export type FeatureActivity = "meeting-notes" | "voice-notes";

export function isLoggedAction(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (Object.hasOwn(commands, value) ||
      [
        "bookmark",
        "focus-tab",
        "mute-tab",
        "pause-tab",
        "chatgpt-browser",
        "meeting-notes",
        "voice-notes",
      ].includes(value))
  );
}

export function readActionLog(value: unknown, now: number): ActionLogEntry[] {
  if (!Array.isArray(value)) return [];
  const result: ActionLogEntry[] = [];
  for (const entry of value as unknown[]) {
    if (result.length === actionLogLimit) break;
    if (
      !entry ||
      typeof entry !== "object" ||
      !("at" in entry) ||
      typeof entry.at !== "number" ||
      !Number.isSafeInteger(entry.at) ||
      entry.at <= now - actionLogRetention ||
      entry.at > now ||
      !("action" in entry) ||
      !isLoggedAction(entry.action) ||
      !("level" in entry)
    )
      continue;
    const { at, action, level } = entry;
    const origin =
      "source" in entry && entry.source === "assistant"
        ? ({ source: entry.source } as const)
        : {};
    if (level === "info") result.push({ at, action, level, ...origin });
    else if (
      level === "error" &&
      "code" in entry &&
      typeof entry.code === "string" &&
      entry.code === commandErrorCode({ code: entry.code })
    ) {
      result.push({ at, action, level, code: entry.code, ...origin });
    }
  }
  return result;
}
