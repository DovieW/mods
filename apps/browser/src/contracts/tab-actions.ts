import { parseTabTarget, type DiscardTarget } from "./tab-discard";

export const maxActionBatch = 100;
export const minRefreshSeconds = 30;
export const maxRefreshSeconds = 86_400;
export const maxRefreshJobs = 20;
export const REFRESH_SCHEDULES_KEY = "mods.tabRefresh.jobs.v1";

export type TabBatchAction = "reload" | "close-duplicates";
export type TabActionsRequest =
  | { action: TabBatchAction; tabs: DiscardTarget[] }
  | { action: "start-refresh"; tab: DiscardTarget; seconds: number }
  | { action: "stop-refresh"; tab: DiscardTarget }
  | { action: "list-refresh" };

export type RefreshJob = { tab: DiscardTarget; seconds: number; next: number };

export type TabBatchResult = {
  changed: number;
  queued: number;
  skipped: Record<string, number>;
};

export function validRefreshSeconds(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= minRefreshSeconds &&
    value <= maxRefreshSeconds
  );
}

export function parseTabActionsRequest(
  value: unknown,
): TabActionsRequest | undefined {
  if (!value || typeof value !== "object" || !("action" in value)) return;
  const { action } = value;
  if (action === "list-refresh") return { action };
  if (action === "start-refresh" || action === "stop-refresh") {
    const tab = "tab" in value && parseTabTarget(value.tab);
    if (!tab) return;
    if (action === "stop-refresh") return { action, tab };
    if ("seconds" in value && validRefreshSeconds(value.seconds))
      return { action, tab, seconds: value.seconds };
    return;
  }
  if (action !== "reload" && action !== "close-duplicates") return;
  if (
    !("tabs" in value) ||
    !Array.isArray(value.tabs) ||
    !value.tabs.length ||
    value.tabs.length > maxActionBatch
  )
    return;
  const tabs: DiscardTarget[] = [];
  const ids = new Set<number>();
  for (const raw of value.tabs as unknown[]) {
    const tab = parseTabTarget(raw);
    if (!tab || ids.has(tab.id)) return;
    tabs.push(tab);
    ids.add(tab.id);
  }
  return { action, tabs };
}
