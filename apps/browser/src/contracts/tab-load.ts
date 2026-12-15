import type { Tab } from "./browser";

export type TabRuleNavigation = { ruleId: string; destination: string };
type LoadResult = "started" | "queued" | "skipped";

export type TabLoads = {
  open: (
    options: chrome.tabs.CreateProperties,
    incognito: boolean,
  ) => Promise<Tab>;
  reload: (tab: Tab, schedule?: number) => Promise<LoadResult>;
  navigate: (tab: Tab, navigation: TabRuleNavigation) => Promise<LoadResult>;
  cancelScheduled: (id?: number) => Promise<void>;
};
