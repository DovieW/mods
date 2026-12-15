import { maxEffectiveRules } from "../../../core/settings-profiles/model";
import {
  editorProfile,
  hasProfiles,
  writeProfileTarget,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { originPattern } from "../../../core/rules/scope";
import { isOptionsSender } from "../../../platform/chrome/options-sender";
import { isAssistantPanel } from "../../../platform/chrome/side-panel";
import { cosmeticRule, cosmeticRuleTarget } from "../domain/cosmetic";
import { registerDocumentRewrite } from "./document-rewrite";
import { editedRewriteRule, rewriteChange } from "../domain/rewrite-settings";
import { sha256 } from "../../../platform/crypto/sha256";
import * as z from "zod/mini";
import {
  pageNetworkRules,
  firstPageNetworkId,
  ruleOrigins,
} from "../domain/network";
import {
  maxPageRules,
  needsPageStyle,
  validatePageRule,
  type PageRule,
} from "../domain/rules";
import {
  allWebOrigins,
  activePageRulesKey,
  markedLinksKey,
  pageRulesKey,
  pendingPageRulesKey,
  readRuleSettings,
} from "./storage";

const contentId = "browser-mods-page-rules";

function networkSnapshot(rules: chrome.declarativeNetRequest.Rule[]) {
  return JSON.stringify(
    rules.toSorted((left, right) => left.id - right.id),
    (_key, value: unknown) => {
      if (!value || typeof value !== "object" || Array.isArray(value))
        return value;
      const fields = Object.entries(value as Record<string, unknown>);
      return Object.fromEntries(
        fields.sort(([left], [right]) => left.localeCompare(right)),
      );
    },
  );
}

export function registerPageRules() {
  const documentRewrite = registerDocumentRewrite();
  let pending: Promise<unknown> = Promise.resolve();
  function queue<T>(task: () => Promise<T>) {
    const work = pending.then(task);
    pending = work.catch(() => undefined);
    return work;
  }

  async function apply(
    rules: PageRule[],
    markLinks: boolean,
    previous: Awaited<ReturnType<typeof readRuleSettings>>,
  ) {
    const [granted, installed, network, markAllowed] = await Promise.all([
      Promise.all(
        rules.map(
          async (rule) =>
            rule.enabled &&
            chrome.permissions.contains({ origins: ruleOrigins(rule) }),
        ),
      ),
      chrome.scripting.getRegisteredContentScripts({ ids: [contentId] }),
      chrome.declarativeNetRequest.getDynamicRules(),
      markLinks && chrome.permissions.contains({ origins: allWebOrigins }),
    ]);
    const active = rules.filter((_rule, index) => granted[index]);
    const wanted = pageNetworkRules(
      active,
      chrome.runtime.getURL("blocked.html"),
    );
    const existing = network.filter(
      ({ id }) =>
        id >= firstPageNetworkId &&
        id < firstPageNetworkId + 2 * maxEffectiveRules,
    );
    const matches = markAllowed
      ? allWebOrigins
      : [...new Set(active.filter(needsPageStyle).map(originPattern))].sort();
    const networkChanged =
      networkSnapshot(existing) !== networkSnapshot(wanted);
    const scriptChanged =
      JSON.stringify(installed[0]?.matches?.toSorted() ?? []) !==
      JSON.stringify(matches);
    const effectsChanged = networkChanged || scriptChanged;
    // The saved rules remain authoritative until the new Chrome state is committed.
    if (effectsChanged && !previous.pending)
      await chrome.storage.local.set({ [pendingPageRulesKey]: true });
    if (networkChanged) {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: existing.map(({ id }) => id),
        addRules: wanted,
      });
    }
    if (scriptChanged && matches.length) {
      const script: chrome.scripting.RegisteredContentScript = {
        id: contentId,
        matches,
        js: ["page-rules.js"],
        runAt: "document_start",
      };
      if (!installed.length)
        await chrome.scripting.registerContentScripts([script]);
      else await chrome.scripting.updateContentScripts([script]);
    } else if (scriptChanged)
      await chrome.scripting.unregisterContentScripts({ ids: [contentId] });
    const profiled = await hasProfiles();
    if (
      effectsChanged ||
      previous.pending ||
      JSON.stringify(active) !== JSON.stringify(previous.active) ||
      JSON.stringify(rules) !== JSON.stringify(previous.rules) ||
      markAllowed !== previous.markLinks
    )
      await chrome.storage.local.set({
        [activePageRulesKey]: active,
        ...(profiled
          ? {}
          : { [pageRulesKey]: rules, [markedLinksKey]: markAllowed }),
        [pendingPageRulesKey]: false,
      });
  }

  function reconcile(knownInstalledState = false) {
    void queue(async () => {
      const saved = await readRuleSettings();
      if (
        knownInstalledState ||
        saved.pending ||
        saved.rules.length ||
        saved.markLinks
      )
        await apply(saved.rules, saved.markLinks, saved);
    }).catch(() => {
      console.error("Browser Mods: Could not reconcile page rules.");
    });
  }
  async function save(
    previous: Awaited<ReturnType<typeof readRuleSettings>>,
    rules: PageRule[],
    markLinks: boolean,
    edit?: string,
    updateMark = false,
  ) {
    if (await hasProfiles()) {
      await writeSettings(
        "local",
        updateMark
          ? { [markedLinksKey]: markLinks }
          : { [pageRulesKey]: rules },
        edit,
      );
      return;
    }
    try {
      await apply(rules, markLinks, previous);
    } catch {
      await readRuleSettings()
        .then((saved) => apply(previous.rules, previous.markLinks, saved))
        .catch(() => {});
      throw Error(
        "Chrome could not apply this change. Check the address length and permissions.",
      );
    }
  }

  async function saveAssistantRule(
    request: object,
    sender: chrome.runtime.MessageSender,
  ) {
    if (!(await isAssistantPanel(sender)))
      throw Error("Open AI Assistant in the sidebar to save a rule.");
    const parsed = cosmeticRuleTarget.safeParse(request);
    if (!parsed.success) throw Error("Invalid Hide element target.");
    const { tabId, documentId, tag, id, address, profile } = parsed.data;
    const rule = cosmeticRule(address, tag, id);
    if (!rule)
      throw Error("This element cannot be saved as a Hide element rule.");
    return queue(async () => {
      const tab = await chrome.tabs.get(tabId);
      if (
        tab.incognito ||
        tab.pendingUrl ||
        tab.url !== address ||
        tab.discarded ||
        tab.frozen
      )
        throw Error("Page changed during review.");
      if (!(await chrome.permissions.contains({ origins: ruleOrigins(rule) })))
        throw Error("Allow site access in the sidebar to save this rule.");
      const active = (await writeProfileTarget()) ?? "personal";
      if (profile !== active)
        throw Error("Settings profile changed during review.");
      const [frame] = await chrome.scripting
        .executeScript({
          target: { tabId, documentIds: [documentId] },
          func: (url, selector, detail) => {
            const matches = document.querySelectorAll(selector);
            const element = matches[0];
            return (
              location.href === url &&
              matches.length === 1 &&
              !!element?.matches(detail) &&
              !!element.getClientRects().length &&
              !element.closest("[hidden],[inert],[aria-hidden='true']") &&
              getComputedStyle(element).visibility === "visible"
            );
          },
          args: [address, `#${id}`, rule.detail],
        })
        .catch(() => []);
      if (frame?.frameId !== 0 || frame.result !== true)
        throw Error("Page or element changed during review.");
      const previous = await readRuleSettings(active);
      const existing = previous.rules.find(
        (entry) =>
          entry.enabled &&
          entry.action === rule.action &&
          entry.scope === rule.scope &&
          entry.source === rule.source &&
          entry.detail === rule.detail &&
          !entry.exceptions.length,
      );
      if (existing) return existing.id;
      if (previous.rules.length >= maxPageRules)
        throw Error(`You can save up to ${maxPageRules} page rules.`);
      const saved = { ...rule, id: crypto.randomUUID() };
      await save(
        previous,
        [...previous.rules, saved],
        previous.markLinks,
        active,
      );
      return saved.id;
    });
  }
  async function saveAssistantRewrite(
    request: object,
    sender: chrome.runtime.MessageSender,
  ) {
    if (!(await isAssistantPanel(sender)))
      throw Error("Open AI Assistant in the sidebar to save a rule.");
    const schema = z.object({
      tabId: z.int(),
      documentId: z.string(),
      address: z.string(),
      profile: z.string(),
      source: z.string().check(z.minLength(1), z.maxLength(262144)),
      scriptSource: z.string().check(z.minLength(1), z.maxLength(262144)),
      scope: z.literal(["page", "site"]),
      reloadOnly: z.optional(z.boolean()),
    });
    const parsed = schema.safeParse(request);
    if (!parsed.success) throw Error("Invalid document rewrite target.");
    const {
      tabId,
      documentId,
      address,
      profile,
      source,
      scriptSource,
      scope,
      reloadOnly,
    } = parsed.data;
    const position = scriptSource.indexOf(source);
    if (position < 0 || scriptSource.indexOf(source, position + 1) >= 0)
      throw Error("The selected text must occur once in the script.");
    const url = URL.parse(address);
    if (!url || !["http:", "https:"].includes(url.protocol))
      throw Error("This page cannot use a rewrite rule.");
    const rule = validatePageRule({
      action: "remove-document-text",
      name: "Remove selected inline script",
      detail: source,
      scope: scope === "site" ? "domain" : "path",
      source: scope === "site" ? url.hostname : url.origin + url.pathname,
      subdomains: false,
      exceptions: [],
      enabled: true,
      ...(reloadOnly ? { reloadOnly: true } : {}),
    });
    if (!rule) throw Error("The script cannot be saved as a rule.");
    return queue(async () => {
      const tab = await chrome.tabs.get(tabId);
      if (
        tab.incognito ||
        tab.pendingUrl ||
        tab.url !== address ||
        tab.discarded ||
        tab.frozen
      )
        throw Error("Page changed during review.");
      if (!(await chrome.permissions.contains({ origins: ruleOrigins(rule) })))
        throw Error("Allow site access in the sidebar to save this rule.");
      const active = (await writeProfileTarget()) ?? "personal";
      if (profile !== active)
        throw Error("Settings profile changed during review.");
      const [frame] = await chrome.scripting
        .executeScript({
          target: { tabId, documentIds: [documentId] },
          func: (expected: string) =>
            Array.from(document.scripts).filter(
              (script) =>
                !script.hasAttribute("src") && script.text === expected,
            ).length === 1,
          args: [scriptSource],
        })
        .catch(() => []);
      if (frame?.frameId !== 0 || frame.result !== true)
        throw Error(
          "The script changed or no longer uniquely matches this page.",
        );
      const previous = await readRuleSettings(active);
      const existing = previous.rules.find(
        (entry) =>
          entry.enabled &&
          entry.action === rule.action &&
          entry.scope === rule.scope &&
          entry.source === rule.source &&
          entry.detail === rule.detail &&
          entry.reloadOnly === rule.reloadOnly &&
          !entry.exceptions.length,
      );
      if (existing)
        return { ruleId: existing.id, ...(await documentRewrite.ready(tabId)) };
      if (previous.rules.length >= maxPageRules)
        throw Error(`You can save up to ${maxPageRules} page rules.`);
      const saved = { ...rule, id: crypto.randomUUID() };
      await save(
        previous,
        [...previous.rules, saved],
        previous.markLinks,
        active,
      );
      return { ruleId: saved.id, ...(await documentRewrite.ready(tabId)) };
    });
  }

  async function changeAssistantRewrite(
    raw: unknown,
    sender: chrome.runtime.MessageSender,
  ) {
    if (!(await isAssistantPanel(sender)))
      throw Error("Open the AI Assistant sidebar.");
    const { profile, id, version, operation, edit } = rewriteChange.parse(raw);
    return queue(async () => {
      const active = (await writeProfileTarget()) ?? "personal";
      if (profile !== active)
        throw Error("Settings profile changed during review.");
      const previous = await readRuleSettings(active);
      const rules = [...previous.rules];
      if (operation === "create") {
        const rule = editedRewriteRule(edit);
        if (!rule || id || version)
          throw Error(
            "Enter a rule name, matching address, scope and exact text.",
          );
        if (rules.length >= maxPageRules)
          throw Error(`You can save up to ${maxPageRules} page rules.`);
        const ruleId = crypto.randomUUID();
        await save(
          previous,
          [...rules, { ...rule, id: ruleId }],
          previous.markLinks,
          active,
        );
        return ruleId;
      }
      const index = rules.findIndex(
        (rule) => rule.id === id && rule.action === "remove-document-text",
      );
      const before = rules[index];
      if (
        !before ||
        (await sha256(JSON.stringify([index, before]))) !== version
      )
        throw Error("The rule changed during review.");
      if (operation === "update") {
        const rule = editedRewriteRule(edit, before);
        if (!rule)
          throw Error("Check the rule name, address and action fields.");
        rules[index] = { ...rule, id: before.id };
      } else {
        rules.splice(index, 1);
        if (operation !== "remove")
          rules.splice(
            Math.max(0, index + (operation === "move-up" ? -1 : 1)),
            0,
            before,
          );
      }
      await save(previous, rules, previous.markLinks, active);
      return before.id;
    });
  }
  // A worker can restart between writes while the browser stays open.
  void queue(async () => {
    if (
      (await chrome.storage.local.get(pendingPageRulesKey))[
        pendingPageRulesKey
      ] !== true
    )
      return;
    const saved = await readRuleSettings();
    await apply(saved.rules, saved.markLinks, saved);
  }).catch(() => {
    console.error("Browser Mods: Could not recover page rules.");
  });
  chrome.storage.local.onChanged.addListener((changes) => {
    if (pageRulesKey in changes || markedLinksKey in changes)
      void hasProfiles()
        .then((active) => {
          if (active) reconcile(true);
        })
        .catch(() => {});
  });
  chrome.runtime.onStartup.addListener(() => {
    reconcile(true);
  });
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason !== "install") reconcile(true);
  });
  for (const event of [
    chrome.permissions.onAdded,
    chrome.permissions.onRemoved,
  ])
    event.addListener(({ origins }) => {
      if (origins?.length) reconcile();
    });

  chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
    if (
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      raw.type === "mods.pageRules.reloadWithRules" &&
      "tabId" in raw &&
      typeof raw.tabId === "number" &&
      Number.isSafeInteger(raw.tabId) &&
      "address" in raw &&
      typeof raw.address === "string" &&
      (isOptionsSender(sender) || "windowId" in raw)
    ) {
      const { tabId, address } = raw;
      const options = isOptionsSender(sender);
      const windowId = options
        ? sender.tab?.windowId
        : "windowId" in raw
          ? raw.windowId
          : undefined;
      void (async () => {
        if (
          typeof windowId !== "number" ||
          !Number.isSafeInteger(windowId) ||
          (options
            ? sender.tab?.incognito !== false
            : !(await isAssistantPanel(sender)))
        )
          throw Error("Open Page Scripts or the AI Assistant sidebar.");
        const documentId =
          !options && "documentId" in raw && typeof raw.documentId === "string"
            ? raw.documentId
            : undefined;
        if (!options && !documentId)
          throw Error("The original document is unavailable.");
        await documentRewrite.reload(tabId, address, windowId, documentId);
      })().then(
        () => {
          respond({ ok: true });
        },
        (error: unknown) => {
          respond({
            error:
              error instanceof Error
                ? error.message
                : "Could not reload with rules.",
          });
        },
      );
      return true;
    }
    if (
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      raw.type === "mods.pageRules.assistantChangeRewrite" &&
      "change" in raw
    ) {
      void changeAssistantRewrite(raw.change, sender).then(
        (id) => {
          respond({ id });
        },
        (error: unknown) => {
          respond({
            error:
              error instanceof Error
                ? error.message
                : "Could not update the rewrite rule.",
          });
        },
      );
      return true;
    }
    if (
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      raw.type === "mods.pageRules.rewriteStatus" &&
      "tabId" in raw &&
      typeof raw.tabId === "number"
    ) {
      void (
        isOptionsSender(sender)
          ? Promise.resolve(true)
          : isAssistantPanel(sender)
      ).then((allowed) => {
        respond(
          allowed
            ? documentRewrite.status(raw.tabId as number)
            : { error: "Open AI Assistant in the sidebar." },
        );
      });
      return true;
    }
    if (
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      raw.type === "mods.pageRules.assistantRewrite"
    ) {
      void saveAssistantRewrite(raw, sender).then(
        (result) => {
          respond(result);
        },
        (reason: unknown) => {
          respond({
            error:
              reason instanceof Error
                ? reason.message
                : "Could not save the rule.",
          });
        },
      );
      return true;
    }
    if (
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      raw.type === "mods.pageRules.assistantHide"
    ) {
      void saveAssistantRule(raw, sender).then(
        (ruleId) => {
          respond({ ruleId });
        },
        (reason: unknown) => {
          respond({
            error:
              reason instanceof Error
                ? reason.message
                : "Could not save the Hide element rule.",
          });
        },
      );
      return true;
    }
    if (
      !isOptionsSender(sender) ||
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      raw.type !== "mods.pageRules.change" ||
      !("operation" in raw)
    )
      return false;
    const request = raw;
    const edit = editorProfile(sender.url);
    void queue(async () => {
      const previous = await readRuleSettings(edit);
      let { rules, markLinks } = previous;
      if (
        request.operation === "mark" &&
        "enabled" in request &&
        typeof request.enabled === "boolean"
      )
        markLinks = request.enabled;
      else if (
        (request.operation === "save" ||
          request.operation === "block-script") &&
        "rule" in request
      ) {
        const rule = validatePageRule(request.rule);
        if (!rule)
          throw Error("Check the rule name, address and action fields.");
        let id: string | null;
        if (request.operation === "block-script") {
          if (
            rule.action !== "block-script" ||
            !rule.enabled ||
            rule.exceptions.length
          )
            throw Error("Check the selected script and site.");
          if (
            !(await chrome.permissions.contains({ origins: ruleOrigins(rule) }))
          )
            throw Error("Allow site access to block this script.");
          id =
            rules.find(
              (saved) =>
                saved.action === "block-script" &&
                saved.source === rule.source &&
                saved.detail === rule.detail &&
                !saved.exceptions.length,
            )?.id ?? null;
        } else {
          if (
            !("id" in request) ||
            (request.id !== null && typeof request.id !== "string")
          )
            throw Error("Unknown rule change.");
          id = request.id;
          if (id && !rules.some((saved) => saved.id === id))
            throw Error("This rule was changed in another settings tab.");
        }
        if (!id && rules.length >= maxPageRules)
          throw Error(`You can save up to ${maxPageRules} page rules.`);
        rules = id
          ? rules.map((saved) =>
              saved.id !== id
                ? saved
                : request.operation === "block-script"
                  ? { ...saved, enabled: true }
                  : { ...rule, id },
            )
          : [...rules, { ...rule, id: crypto.randomUUID() }];
      } else if ("id" in request && typeof request.id === "string") {
        const id = request.id;
        const index = rules.findIndex((rule) => rule.id === id);
        if (id && index < 0)
          throw Error("This rule was changed in another settings tab.");
        if (request.operation === "remove" && index >= 0) {
          rules = rules.filter((rule) => rule.id !== id);
        } else if (
          request.operation === "move" &&
          index >= 0 &&
          "offset" in request &&
          (request.offset === -1 || request.offset === 1)
        ) {
          const target = index + request.offset;
          if (target < 0 || target >= rules.length) return;
          rules = [...rules];
          const [rule] = rules.splice(index, 1);
          if (rule) rules.splice(target, 0, rule);
        } else throw Error("Unknown rule change.");
      } else throw Error("Unknown rule change.");
      await save(
        previous,
        rules,
        markLinks,
        edit,
        request.operation === "mark",
      );
    }).then(
      () => {
        respond({ ok: true });
      },
      (reason: unknown) => {
        respond({
          error:
            reason instanceof Error
              ? reason.message
              : "Could not update page rules.",
        });
      },
    );
    return true;
  });
}
