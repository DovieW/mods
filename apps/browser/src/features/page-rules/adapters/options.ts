import {
  editorProfile,
  settingChanges,
} from "../../../platform/storage/settings-profiles";
import { httpUrl } from "../../../core/rules/scope";
import { ruleOrigins } from "../domain/network";
import {
  matchingPageRules,
  orderedPageRules,
  pageActions,
  validatePageRule,
  type PageDraft,
  type PageRule,
} from "../domain/rules";
import { verifyScriptPage, type ScriptPage } from "./inspect";
import { documentRewriteStatus } from "./assistant";
import {
  activePageRulesKey,
  allWebOrigins,
  markedLinksKey,
  pageRulesKey,
  readRuleSettings,
} from "./storage";

type Change =
  | { operation: "mark"; enabled: boolean }
  | { operation: "save"; id: string | null; rule: PageDraft }
  | { operation: "block-script"; rule: PageDraft }
  | { operation: "remove"; id: string }
  | { operation: "move"; id: string; offset: -1 | 1 };

async function change(change: Change) {
  const response: { ok?: boolean; error?: string } | undefined =
    await chrome.runtime.sendMessage({
      type: "mods.pageRules.change",
      ...change,
    });
  if (!response?.ok)
    throw Error(response?.error ?? "Could not change page rules.");
}

export const pageRulesOptions = {
  async reloadWithRules(source: ScriptPage) {
    await verifyScriptPage(source);
    const result: { ok?: boolean; error?: string } | undefined =
      await chrome.runtime.sendMessage({
        type: "mods.pageRules.reloadWithRules",
        tabId: source.id,
        address: source.url,
      });
    if (!result?.ok)
      throw Error(result?.error ?? "Could not reload with rules.");
  },
  rewriteStatus: documentRewriteStatus,
  read: () => readRuleSettings(editorProfile()),
  async save(id: string | null, rule: PageDraft, grant: boolean) {
    const access = { origins: ruleOrigins(rule) };
    if (rule.enabled && grant && !(await chrome.permissions.contains(access)))
      await chrome.permissions.request(access);
    await change({ operation: "save", id, rule });
  },
  async blockScript(source: ScriptPage, url: string, name: string) {
    const page = httpUrl(source.url);
    const rule = validatePageRule({
      action: "block-script",
      scope: "domain",
      source: page?.hostname,
      name: name.slice(0, 120),
      detail: url,
      enabled: true,
      subdomains: true,
      exceptions: [],
    });
    if (!rule)
      throw Error("Chrome cannot block this script URL for this site.");
    await verifyScriptPage(source);
    const access = { origins: ruleOrigins(rule) };
    if (!(await chrome.permissions.contains(access))) {
      if (!(await chrome.permissions.request(access)))
        throw Error("Allow site access to block this script.");
      await verifyScriptPage(source);
    }
    await change({ operation: "block-script", rule });
  },
  remove: (id: string) => change({ operation: "remove", id }),
  move: (id: string, offset: -1 | 1) =>
    change({ operation: "move", id, offset }),
  async mark(enabled: boolean) {
    if (
      enabled &&
      !(await chrome.permissions.contains({ origins: allWebOrigins })) &&
      !(await chrome.permissions.request({ origins: allWebOrigins }))
    )
      throw Error("Site access is needed to mark blocked links on web pages.");
    await change({ operation: "mark", enabled });
  },
  watch(refresh: () => void) {
    const changed = (raw: Record<string, chrome.storage.StorageChange>) => {
      const changes = settingChanges(raw, "local", "local", true);
      if (
        pageRulesKey in changes ||
        activePageRulesKey in changes ||
        markedLinksKey in changes
      )
        refresh();
    };
    chrome.storage.local.onChanged.addListener(changed);
    return () => {
      chrome.storage.local.onChanged.removeListener(changed);
    };
  },
};

const describesEffect = {
  "block-site": "Block site",
  "block-images": "Block image requests",
  "hide-images": "Hide images on the page",
  "allow-images": "Allow image requests under Page rules",
  "block-script": "Block external script",
  "remove-document-text": "Remove text from the document",
  "hide-element": "Hide matching elements",
  "dark-element": "Darken matching elements",
  "protect-shortcut": "Protect a shortcut",
} as const;

export async function readPageRulePreview() {
  const { rules } = await readRuleSettings();
  const ordered = orderedPageRules(rules);
  const grants = new Map<string, Promise<boolean>>();
  const allowed = await Promise.all(
    ordered.map((rule) => {
      const origins = ruleOrigins(rule);
      const key = origins.toSorted().join(" ");
      const existing = grants.get(key);
      if (existing) return existing;
      const access = chrome.permissions.contains({ origins });
      grants.set(key, access);
      return access;
    }),
  );
  const active = ordered.filter((_rule, index) => allowed[index]);
  const missing = ordered.filter((_rule, index) => !allowed[index]);
  function describe(rule: PageRule) {
    return {
      name: rule.name,
      action: describesEffect[rule.action],
      reload:
        rule.action === "hide-images" ||
        rule.action === "hide-element" ||
        rule.action === "dark-element" ||
        rule.action === "protect-shortcut"
          ? "Reload if the page is already open and the rule has yet to apply."
          : "Applies on the next page load.",
      detail:
        rule.action === "block-script" ||
        rule.action === "hide-element" ||
        rule.action === "dark-element" ||
        rule.action === "protect-shortcut"
          ? rule.detail
          : undefined,
    };
  }
  return {
    at(url: URL, script?: URL) {
      const address = script?.href.split("#", 1)[0];
      const eligible = (rule: PageRule) =>
        rule.action !== "block-script" || !address || rule.detail === address;
      const applied = matchingPageRules(active, url).filter(eligible);
      return {
        blocked: applied.find(({ action }) => action === "block-site")?.name,
        effects: applied
          .filter(({ action }) => action !== "block-site")
          .map(describe),
        missing: matchingPageRules(missing, url)
          .filter(eligible)
          .map((rule) => `${rule.name} (${pageActions[rule.action]})`),
      };
    },
  };
}
