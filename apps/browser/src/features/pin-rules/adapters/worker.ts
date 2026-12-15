import {
  editorProfile,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { normalizeScope } from "../../../core/rules/scope";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { isOptionsSender } from "../../../platform/chrome/options-sender";
import {
  matchesPinRule,
  maxPinRules,
  pinRuleRequest,
  type PinRule,
  type PinRuleReply,
  type PinRunResult,
} from "../domain/rules";
import { loadPinRules, pinRulesKey } from "./storage";

type Trigger = "onActivate" | "onLoad";

export function registerPinRules(api: BrowserPort) {
  let cached: ReturnType<typeof loadPinRules> | undefined;
  let pending = Promise.resolve<unknown>(undefined);

  function rules() {
    const snapshot = (cached ??= loadPinRules().catch((error: unknown) => {
      if (cached === snapshot) cached = undefined;
      throw error;
    }));
    return snapshot;
  }

  async function pin(
    tabId: number,
    expected: chrome.tabs.Tab,
    snapshot: ReturnType<typeof rules>,
    trigger?: Trigger,
  ) {
    const tab = await api.tabs.get(tabId).catch(() => undefined);
    if (
      snapshot !== cached ||
      !tab ||
      tab.pinned ||
      tab.pendingUrl ||
      tab.windowId !== expected.windowId ||
      tab.incognito !== expected.incognito ||
      tab.url !== expected.url ||
      (trigger && (tab.status !== "complete" || tab.discarded)) ||
      (trigger === "onActivate" && !tab.active)
    )
      return false;
    return (await api.tabs.update(tabId, { pinned: true })).pinned;
  }

  async function apply(
    trigger: Trigger,
    tabId: number,
    windowId: number,
    updated?: chrome.tabs.Tab,
  ) {
    const snapshot = rules();
    const active = (await snapshot).filter(
      (rule) => rule.enabled && rule[trigger],
    );
    if (!active.length) return;
    const tab = updated ?? (await api.tabs.get(tabId).catch(() => undefined));
    if (
      !tab?.url ||
      tab.pinned ||
      tab.pendingUrl ||
      tab.status !== "complete" ||
      tab.discarded ||
      tab.windowId !== windowId ||
      (trigger === "onActivate" && !tab.active) ||
      !matchesPinRule(active, tab.url)
    )
      return;
    const window = await api.windows.get(windowId).catch(() => undefined);
    if (window?.type === "normal") await pin(tabId, tab, snapshot, trigger);
  }

  function reportFailure() {
    console.error("Browser Mods: Could not apply an automatic pin rule.");
  }
  api.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (tab.pinned || tab.pendingUrl || tab.status !== "complete") return;
    if (change.url || change.status === "complete")
      void apply("onLoad", tabId, tab.windowId, tab).catch(reportFailure);
  });
  api.storage.local.onChanged.addListener((changes) => {
    if (pinRulesKey in changes) cached = undefined;
  });
  api.tabs.onActivated.addListener(({ tabId, windowId }) => {
    void apply("onActivate", tabId, windowId).catch(reportFailure);
  });
  async function run(
    rule: PinRule,
    incognito: boolean,
    snapshot: ReturnType<typeof rules>,
  ) {
    const result: PinRunResult = { pinned: 0, skipped: 0 };
    const tabs = await api.tabs.query({ windowType: "normal", pinned: false });
    for (const tab of tabs) {
      if (
        tab.incognito !== incognito ||
        tab.pendingUrl ||
        !matchesPinRule([rule], tab.url)
      )
        continue;
      if (await pin(tab.id, tab, snapshot).catch(() => false)) result.pinned++;
      else result.skipped++;
    }
    return result;
  }

  api.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
    if (!isOptionsSender(sender)) return false;
    const parsed = pinRuleRequest.safeParse(raw);
    if (!parsed.success || !sender.tab) return false;
    const request = parsed.data;
    const { incognito } = sender.tab;
    const edit = editorProfile(sender.url);
    const job = pending.then(async (): Promise<PinRuleReply> => {
      const snapshot = rules();
      const before =
        request.type === "mods.pinRules.run"
          ? await snapshot
          : await loadPinRules(edit);
      const index = before.findIndex(({ id }) => id === request.id);
      if (request.id !== null && index < 0)
        throw Error("This pin rule was removed.");
      if (request.type === "mods.pinRules.run") {
        const rule = before[index];
        if (!rule?.enabled) throw Error("Enable this rule before running it.");
        return { ok: true, run: await run(rule, incognito, snapshot) };
      }
      let next: PinRule[];
      if (request.type === "mods.pinRules.save") {
        const rule = normalizeScope(request.rule);
        if (!rule)
          throw Error("Check the matching address and excluded domains.");
        if (request.id === null && before.length >= maxPinRules)
          throw Error(`You can save up to ${maxPinRules} pin rules.`);
        const record = { ...rule, id: request.id ?? crypto.randomUUID() };
        next = index >= 0 ? before.with(index, record) : [...before, record];
      } else {
        next = before.filter(({ id }) => id !== request.id);
      }
      await writeSettings("local", { [pinRulesKey]: next }, edit, api.storage);
      cached = undefined;
      return { ok: true };
    });
    pending = job.catch(() => undefined);
    void job.then(respond, (error: unknown) => {
      respond({
        error:
          error instanceof Error
            ? error.message
            : "Could not update pin rules.",
      });
    });
    return true;
  });
}
