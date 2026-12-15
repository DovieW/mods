import { readSettings } from "../../../platform/storage/settings-profiles";
import { readPageRules } from "../domain/rules";
import { ruleOrigins } from "../domain/network";

export const pageRulesKey = "mods.pageRules.v1";
export const activePageRulesKey = "mods.pageRules.active.v1";
export const markedLinksKey = "mods.pageRules.markLinks.v1";
export const pendingPageRulesKey = "mods.pageRules.pending.v1";
export const allWebOrigins = ["http://*/*", "https://*/*"];

export async function readRuleSettings(edit?: string) {
  const values = await chrome.storage.local.get([
    pageRulesKey,
    activePageRulesKey,
    markedLinksKey,
    pendingPageRulesKey,
  ]);
  const configured = edit
    ? await readSettings("local", [pageRulesKey, markedLinksKey], edit)
    : values;
  return {
    rules: readPageRules(configured[pageRulesKey]),
    active: readPageRules(values[activePageRulesKey]),
    markLinks: configured[markedLinksKey] === true,
    pending: values[pendingPageRulesKey] === true,
  };
}

export async function pageRuleSiteRequirements() {
  const { rules, markLinks } = await readRuleSettings();
  return [
    ...rules.filter(({ enabled }) => enabled).map(ruleOrigins),
    ...(markLinks ? [allWebOrigins] : []),
  ];
}
