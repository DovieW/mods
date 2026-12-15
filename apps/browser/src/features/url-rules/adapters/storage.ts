import { maxEffectiveRules } from "../../../core/settings-profiles/model";
import { readSettings } from "../../../platform/storage/settings-profiles";
import {
  compatibleProfileRules,
  originPattern,
  readNavigationRules,
  requiresSiteAccess,
  restoreExemptionMatcher,
  type NavigationRuleDraft,
} from "../domain/rules";

export const urlRulesKey = "mods.urlRules.v1";
export const activePageUrlRulesKey = "mods.urlRules.activePage.v1";
export const firstRuleId = 31001;
export const ownedRule = (id: number) =>
  id >= firstRuleId && id < firstRuleId + 3 * maxEffectiveRules;

async function readUrlRules(edit?: string) {
  const stored = await readSettings("local", urlRulesKey, edit);
  return readNavigationRules(stored[urlRulesKey]);
}

export async function loadUrlRules(edit?: string) {
  const rules = await readUrlRules(edit);
  return edit ? rules : compatibleProfileRules(rules);
}

export async function loadRestoreExemptions() {
  return restoreExemptionMatcher(await readUrlRules());
}

export async function urlRuleSiteRequirements() {
  return (await loadUrlRules())
    .filter(requiresSiteAccess)
    .filter((rule) => rule.enabled)
    .map((rule) => [originPattern(rule)]);
}

export async function allowedPatterns(rules: NavigationRuleDraft[]) {
  const patterns = [
    ...new Set(
      rules
        .filter(requiresSiteAccess)
        .filter((rule) => rule.enabled)
        .map(originPattern),
    ),
  ];
  const grants = await Promise.all(
    patterns.map((origin) =>
      chrome.permissions.contains({ origins: [origin] }),
    ),
  );
  return new Set(patterns.filter((_pattern, index) => grants[index]));
}
