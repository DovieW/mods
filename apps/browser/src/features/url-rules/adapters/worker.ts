import { isAssistantPanel } from "../../../platform/chrome/side-panel";
import {
  editorProfile,
  hasProfiles,
  writeSettings,
  writeProfileTarget,
} from "../../../platform/storage/settings-profiles";
import type { TabLoads } from "../../../contracts/tab-load";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { isOptionsSender } from "../../../platform/chrome/options-sender";
import {
  cyclicRules,
  maxNavigationRules,
  compileNavigationRule,
  normaliseRule,
  orderedRules,
  originPattern,
  putNavigationRule,
  requiresSiteAccess,
  type NavigationRule,
  type UrlRuleRun,
} from "../domain/rules";
import {
  allowedPatterns,
  firstRuleId,
  loadUrlRules,
  ownedRule,
  urlRulesKey,
} from "./storage";
import { applyPageUrlRules } from "./register-page-rules";
import { registerUrlRuleActivations, runOnOpenTabs } from "./open-tabs";

async function apply(rules: NavigationRule[]) {
  const siteRules = rules.filter(requiresSiteAccess);
  const [already, grants] = await Promise.all([
    chrome.declarativeNetRequest.getDynamicRules(),
    allowedPatterns(siteRules),
  ]);
  const current = already.filter(({ id }) => ownedRule(id));
  const ordered = orderedRules(siteRules);
  const addRules = ordered.flatMap((rule, index) => {
    if (!grants.has(originPattern(rule))) return [];
    return compileNavigationRule(
      rule,
      firstRuleId + index * 3,
      300 + ordered.length - index,
    );
  });
  if (current.length || addRules.length)
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: current.map(({ id }) => id),
      addRules,
    });
  await applyPageUrlRules(
    ordered.filter(
      (rule) =>
        (rule.kind === "title" || rule.kind === "favicon" || rule.linksOnly) &&
        grants.has(originPattern(rule)),
    ),
  );
}

export function registerUrlRules(api: BrowserPort, loads: TabLoads) {
  registerUrlRuleActivations(api);
  let pending = Promise.resolve<unknown>(undefined);
  function queue<T>(task: () => Promise<T>) {
    const job = pending.then(task);
    pending = job.catch(() => undefined);
    return job;
  }
  function reconcile() {
    void queue(async () => {
      const rules = await loadUrlRules();
      await apply(cyclicRules(rules) ? [] : rules);
    }).catch(() => {
      console.error("Browser Mods: Could not apply automatic URL rules.");
    });
  }
  async function save(
    id: string | null,
    value: unknown,
    edit?: string,
  ): Promise<undefined> {
    const before = await loadUrlRules(edit);
    const rule = normaliseRule(value);
    const previous = before.find((record) => record.id === id);
    if (!rule || (id && !previous))
      throw Error("Enter a valid HTTP or HTTPS rule and check all fields.");
    if (!id && before.length >= maxNavigationRules)
      throw Error(`You can save up to ${maxNavigationRules} URL rules.`);
    if (
      (rule.kind === "redirect" || rule.kind === "strip") &&
      !rule.linksOnly &&
      !compileNavigationRule(rule, firstRuleId, 3).length
    )
      throw Error(
        "This exact address has none of the query parameters the rule removes.",
      );
    const next = putNavigationRule(before, rule, id ?? crypto.randomUUID());
    const reapply =
      requiresSiteAccess(rule) || (!!previous && requiresSiteAccess(previous));
    if (reapply && cyclicRules(next))
      throw Error(
        "These redirects could loop. Choose a destination outside the matching rules.",
      );
    await write(before, next, reapply, edit);
  }

  async function write(
    before: NavigationRule[],
    next: NavigationRule[],
    reapply: boolean,
    edit?: string,
  ) {
    if (await hasProfiles()) {
      await writeSettings("local", { [urlRulesKey]: next }, edit);
      return;
    }
    await chrome.storage.local.set({ [urlRulesKey]: next });
    if (!reapply) return;
    try {
      await apply(next);
    } catch {
      await chrome.storage.local.set({ [urlRulesKey]: before });
      await apply(before).catch(() => {
        reconcile();
      });
      throw Error(
        "Chrome could not apply the URL rules. Your previous rules were kept.",
      );
    }
  }
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason !== "install") reconcile();
  });
  chrome.runtime.onStartup.addListener(reconcile);
  chrome.storage.local.onChanged.addListener((changes) => {
    if (urlRulesKey in changes)
      void hasProfiles()
        .then((active) => {
          if (active) reconcile();
        })
        .catch(() => {});
  });
  for (const event of [
    chrome.permissions.onAdded,
    chrome.permissions.onRemoved,
  ])
    event.addListener(({ origins }) => {
      if (origins?.length) reconcile();
    });
  chrome.runtime.onMessage.addListener((raw: unknown, sender, send) => {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      raw.type !== "mods.assistant.urlTitleRule" ||
      !("value" in raw) ||
      !("profile" in raw) ||
      typeof raw.profile !== "string" ||
      !("existing" in raw) ||
      typeof raw.existing !== "string"
    )
      return false;
    const { value, profile, existing } = raw;
    void (async () => {
      if (!(await isAssistantPanel(sender)))
        throw Error("Open AI Assistant in the side panel.");
      const rule = normaliseRule(value);
      if (rule?.kind !== "title" || rule.scope !== "domain" || rule.subdomains)
        throw Error("Enter a title rule for a single domain.");
      await queue(async () => {
        const target = (await writeProfileTarget()) ?? "personal";
        if (
          target !== profile ||
          JSON.stringify(await loadUrlRules(profile)) !== existing
        )
          throw Error("URL rules changed during review.");
        await save(null, rule, profile);
      });
    })().then(
      () => {
        send({ ok: true });
      },
      (error: unknown) => {
        send({
          error:
            error instanceof Error
              ? error.message
              : "Could not save the title rule.",
        });
      },
    );
    return true;
  });
  chrome.runtime.onMessage.addListener((raw: unknown, sender, send) => {
    if (
      !isOptionsSender(sender) ||
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw)
    )
      return false;
    const edit = editorProfile(sender.url);
    let task: (() => Promise<{ run: UrlRuleRun } | undefined>) | undefined;
    if (
      raw.type === "mods.urlRules.run" &&
      "id" in raw &&
      typeof raw.id === "string" &&
      sender.tab
    ) {
      const id = raw.id;
      const { incognito } = sender.tab;
      task = async () => ({
        run: await runOnOpenTabs(api, loads, id, incognito),
      });
    }
    if (
      raw.type === "mods.urlRules.save" &&
      "id" in raw &&
      (raw.id === null || typeof raw.id === "string") &&
      "value" in raw
    ) {
      const { id, value } = raw;
      task = () => save(id, value, edit);
    }
    if (
      raw.type === "mods.urlRules.remove" &&
      "id" in raw &&
      typeof raw.id === "string"
    ) {
      const { id } = raw;
      task = async (): Promise<undefined> => {
        const before = await loadUrlRules(edit);
        const removed = before.find((rule) => rule.id === id);
        if (!removed) return;
        const next = before.filter((rule) => rule.id !== id);
        await write(before, next, requiresSiteAccess(removed), edit);
      };
    }
    if (!task) return false;
    void queue(task).then(
      (result) => {
        send({ ok: true, ...result });
      },
      (reason: unknown) => {
        send({
          error:
            reason instanceof Error
              ? reason.message
              : "Could not apply this URL rule.",
        });
      },
    );
    return true;
  });
}
