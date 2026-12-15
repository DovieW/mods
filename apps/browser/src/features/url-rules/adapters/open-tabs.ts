import type { Tab } from "../../../contracts/browser";
import type { TabLoads, TabRuleNavigation } from "../../../contracts/tab-load";
import { httpUrl } from "../../../core/rules/scope";
import type { BrowserPort } from "../../../platform/chrome/browser";
import {
  cyclicRules,
  nextNavigationStep,
  orderedRules,
  originPattern,
  type NavigationRule,
  type UrlRuleRun,
} from "../domain/rules";
import { allowedPatterns, loadUrlRules, urlRulesKey } from "./storage";

function loadedAddress(tab: Tab) {
  if (
    tab.status === "complete" &&
    !tab.pendingUrl &&
    !tab.discarded &&
    !tab.frozen &&
    tab.mutedInfo?.reason !== "capture"
  )
    return httpUrl(tab.url);
}

export async function allowUrlRuleNavigation(
  source: string,
  { ruleId, destination }: TabRuleNavigation,
) {
  const rule = (await loadUrlRules()).find(({ id }) => id === ruleId);
  const url = httpUrl(source);
  return (
    !!rule?.enabled &&
    !rule.linksOnly &&
    !!url &&
    nextNavigationStep([rule], url)?.href === destination &&
    (await chrome.permissions.contains({ origins: [originPattern(rule)] }))
  );
}

export async function runOnOpenTabs(
  api: BrowserPort,
  loads: TabLoads,
  ruleId: string,
  incognito: boolean,
): Promise<UrlRuleRun> {
  const rules = await loadUrlRules();
  if (cyclicRules(rules))
    throw Error("Fix the redirect loop before running URL rules.");
  const rule = rules.find(({ id }) => id === ruleId);
  if (!rule?.enabled) throw Error("Enable the URL rule before running it.");
  if (rule.kind === "loadOnRestore")
    throw Error("This rule applies when Chrome restores tabs.");
  if (rule.linksOnly) throw Error("This rule runs when you follow a link.");
  const pattern = originPattern(rule);
  if (!(await api.permissions.contains({ origins: [pattern] })))
    throw Error("Allow site access before running this rule.");
  const tabs = await api.tabs.query({
    status: "complete",
    windowType: "normal",
    url: pattern,
  });
  const result: UrlRuleRun = { started: 0, queued: 0, skipped: 0 };
  for (const tab of tabs) {
    if (tab.incognito !== incognito) continue;
    const url = loadedAddress(tab);
    const step = url && nextNavigationStep([rule], url);
    if (!step) continue;
    try {
      result[await loads.navigate(tab, { ruleId, destination: step.href })]++;
    } catch {
      result.skipped++;
    }
  }
  return result;
}

export function registerUrlRuleActivations(api: BrowserPort) {
  let saved: Promise<NavigationRule[]> | undefined;
  api.storage.local.onChanged.addListener((changes) => {
    if (urlRulesKey in changes) saved = undefined;
  });

  async function onActivated(tabId: number, windowId: number) {
    const snapshot = (saved ??= loadUrlRules()
      .then((rules) => {
        const optedIn = orderedRules(rules).filter(
          (rule) => rule.onActivate && !rule.linksOnly,
        );
        return optedIn.length && cyclicRules(rules) ? [] : optedIn;
      })
      .catch((error: unknown) => {
        if (saved === snapshot) saved = undefined;
        throw error;
      }));
    const rules = await snapshot;
    if (!rules.length) return;
    const tab = await api.tabs.get(tabId).catch(() => undefined);
    if (!tab?.active || tab.windowId !== windowId) return;
    const url = loadedAddress(tab);
    if (!url) return;
    const steps = rules.flatMap((rule) => {
      const step = nextNavigationStep([rule], url);
      return step ? [step] : [];
    });
    if (!steps.length) return;
    const grants = await allowedPatterns(steps.map(({ rule }) => rule));
    const step = steps.find(({ rule }) => grants.has(originPattern(rule)));
    if (!step) return;
    const window = await api.windows.get(windowId).catch(() => undefined);
    if (window?.type !== "normal" || window.incognito !== tab.incognito) return;
    const current = await api.tabs.get(tabId).catch(() => undefined);
    if (
      snapshot === saved &&
      current?.active &&
      current.windowId === windowId &&
      loadedAddress(current)?.href === url.href
    )
      await api.tabs.update(tabId, { url: step.href });
  }

  api.tabs.onActivated.addListener(({ tabId, windowId }) => {
    void onActivated(tabId, windowId).catch(() => {
      console.error("Browser Mods: Could not apply a URL rule on tab switch.");
    });
  });
}
