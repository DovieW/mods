import type { Tab } from "../../../contracts/browser";
import type {
  DiscardPlan,
  DiscardSummary,
} from "../../../contracts/tab-discard";
import { createBrowserPort } from "../../../platform/chrome/browser";
import { discardProtection } from "../domain/discard";
import {
  safeOptions,
  parsePolicy,
  planDiscard,
  type Signal,
  type Policy,
} from "../domain/auto-discard";
import { readPolicy, policyKey, reportKey, type Report } from "./auto-settings";

type State = {
  hot: number[];
  repeat?: boolean;
  offset: number;
  samples: Record<number, { at: number; heap: number; origin: string }>;
  cooldowns: Record<number, number>;
};
const stateKey = policyKey + ".state";
const empty = (): State => ({ hot: [], offset: 0, samples: {}, cooldowns: {} });
type Memory = () => Promise<{ memory?: number; status: string }>;
type Discard = (
  plan: DiscardPlan,
  incognito: boolean,
  guard: () => Promise<boolean>,
  onDiscarded: (id: number) => void,
) => Promise<DiscardSummary>;

async function inspect(tab: Tab, metadata: boolean): Promise<Signal> {
  if (tab.frozen) return { block: "Frozen page" };
  const { protocol, hostname } = new URL(tab.url);
  const origin = protocol + "//" + hostname;
  if (!(await chrome.permissions.contains({ origins: [origin + "/*"] })))
    return metadata ? {} : { block: "No site access" };
  try {
    const result = await Promise.race([
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [tab.url],
        func: (url: string) => {
          if (location.href !== url) return { block: "Changed page" };
          if (
            document.querySelector(
              "iframe, [contenteditable=true]:not(:empty),input[type=password], [aria-busy=true]",
            )
          )
            return { block: "Frame, editor, login or busy page" };
          for (const el of document.querySelectorAll(
            "input,textarea,option,video,audio",
          )) {
            if (el instanceof HTMLMediaElement) {
              if (!el.paused || el.srcObject) return { block: "Media in use" };
            } else if (
              (el instanceof HTMLInputElement &&
                (el.checked !== el.defaultChecked ||
                  (el.type === "file" && el.files?.length))) ||
              ((el instanceof HTMLInputElement ||
                el instanceof HTMLTextAreaElement) &&
                el.value !== el.defaultValue) ||
              (el instanceof HTMLOptionElement &&
                el.selected !== el.defaultSelected)
            )
              return { block: "Form changes" };
          }
          const bytes = (
            performance as Performance & { memory?: { usedJSHeapSize: number } }
          ).memory?.usedJSHeapSize;
          return bytes ? { heap: bytes / 1048576 } : {};
        },
      }),
      new Promise<undefined>((resolve) => setTimeout(resolve, 1500)),
    ]);
    return result?.[0]?.result ?? { block: "Page unavailable" };
  } catch {
    return { block: "Page unavailable" };
  }
}

export function registerAutoDiscard(
  enabled: () => Promise<boolean>,
  scheduled: () => Promise<number[]>,
  memory: Memory,
  discard: Discard,
  run: (task: () => Promise<unknown>) => void,
) {
  const api = createBrowserPort(chrome);
  async function check(policy: Policy, manual: boolean): Promise<Report> {
    const now = Date.now();
    const state =
      ((await chrome.storage.session.get(stateKey))[stateKey] as
        State | undefined) ?? empty();
    const [tabs, groups, jobs, captures, reading] = await Promise.all([
      api.tabs.query({ windowType: "normal" }),
      chrome.tabGroups.query({}),
      scheduled(),
      (
        api.tabCapture as typeof chrome.tabCapture | undefined
      )?.getCapturedTabs(),
      manual ||
      (policy.mode !== "timer" &&
        policy.rules.some((r) => r.enabled && r.trigger === "memory"))
        ? memory()
        : Promise.resolve({ status: "" }),
    ]);
    const protectedIds = new Set(jobs);
    for (const item of captures ?? [])
      if (["active", "pending"].includes(item.status))
        protectedIds.add(item.tabId);
    const signals = new Map<number, Signal>();
    const ctx = {
      now,
      ...reading,
      protectedIds,
      groups: new Map(groups.map((g) => [g.id, g])),
      signals,
      hot: state.hot,
      cooldowns: state.cooldowns,
    };
    const monitorHeap =
      policy.mode !== "timer" &&
      policy.rules.some(
        (r) => r.enabled && (r.trigger === "heap" || r.trigger === "growth"),
      );
    const eligible = planDiscard(policy, tabs, ctx)
      .rows.filter(
        (r) => !r.blocked && (manual || monitorHeap || r.hit.length > 0),
      )
      .map((r) => r.tab);
    const ids = new Set(tabs.map((t) => t.id));
    for (const [id, v] of Object.entries(state.samples))
      if (!ids.has(+id) || now - v.at > 120000)
        Reflect.deleteProperty(state.samples, id);
    for (const [id, v] of Object.entries(state.cooldowns))
      if (!ids.has(+id) || now > v) Reflect.deleteProperty(state.cooldowns, id);
    const offset = state.offset % Math.max(1, eligible.length);
    const sample = [
      ...eligible.slice(offset),
      ...eligible.slice(0, offset),
    ].slice(0, 24);
    // Revisit each cohort once before rotating so large sessions also get growth comparisons.
    const compare =
      policy.mode !== "timer" &&
      policy.rules.some((r) => r.enabled && r.trigger === "growth") &&
      sample.some((t) => state.samples[t.id] !== undefined);
    state.offset =
      policy.mode !== "timer" &&
      policy.rules.some((r) => r.enabled && r.trigger === "growth") &&
      !compare &&
      !state.repeat
        ? offset
        : offset + sample.length;
    state.repeat = !state.repeat;
    for (const tab of eligible)
      signals.set(tab.id, { block: "Awaiting next sample" });
    for (let i = 0; i < sample.length; i += 6)
      await Promise.all(
        sample.slice(i, i + 6).map(async (tab) => {
          const signal = await inspect(tab, policy.metadata);
          const previous = state.samples[tab.id];
          if (signal.heap !== undefined) {
            const origin = new URL(tab.url).origin;
            if (previous?.origin === origin)
              signal.growth = signal.heap - previous.heap;
            state.samples[tab.id] = { at: now, heap: signal.heap, origin };
          }
          signals.set(tab.id, signal);
        }),
      );
    const { hot, rows } = planDiscard(policy, tabs, ctx);
    state.hot = hot;
    const lines: string[] = [];
    const execute =
      !manual && (policy.mode === "auto" || policy.mode === "timer");
    for (const row of rows) {
      const { tab, pick, reason, signal } = row;
      let action = pick ? "Would discard" : "Keep";
      if (execute && pick) {
        const result = await discard(
          {
            ...safeOptions,
            tabs: [{ id: tab.id, url: tab.url, windowId: tab.windowId }],
          },
          false,
          async () => {
            const fresh = await api.tabs.get(tab.id);
            if (
              fresh.url !== tab.url ||
              (fresh.title !== tab.title &&
                fresh.title !== "⏸︎ " + (tab.title ?? "")) ||
              fresh.windowId !== tab.windowId ||
              fresh.groupId !== tab.groupId ||
              fresh.lastAccessed !== tab.lastAccessed ||
              fresh.incognito ||
              fresh.highlighted ||
              (fresh.splitViewId ?? -1) >= 0 ||
              discardProtection(fresh, safeOptions)
            )
              return false;
            if (fresh.groupId >= 0) {
              const group = await chrome.tabGroups.get(fresh.groupId);
              const old = ctx.groups.get(fresh.groupId);
              if (
                !old ||
                group.title !== old.title ||
                group.collapsed !== old.collapsed
              )
                return false;
            }
            if (
              (await scheduled()).includes(tab.id) ||
              (await inspect(tab, policy.metadata)).block
            )
              return false;
            return (
              (await enabled()) &&
              JSON.stringify(await readPolicy()) === JSON.stringify(policy)
            );
          },
          (id) => {
            state.cooldowns[id] = now + 3600000;
          },
        );
        action = result.discarded ? "Discarded" : "Skipped";
      }
      if (lines.length < 100 || pick)
        lines.push(
          `${action} · ${new URL(tab.url).hostname} · ${reason} · ${row.idle} min idle${signal?.heap === undefined ? "" : ` · ${Math.round(signal.heap)} MiB JS`}`,
        );
    }
    const report = {
      at: now,
      status: `${reading.status} ${rows.length} loaded web tabs. Checked ${sample.length} background pages. ${sample.filter((t) => signals.get(t.id)?.heap !== undefined).length} heap samples.`,
      rows: lines,
    };
    if (!manual)
      await chrome.storage.session.set({
        [stateKey]: state,
        [reportKey]: report,
      });
    return report;
  }
  async function reconcile() {
    await chrome.alarms.clear(policyKey);
    await chrome.storage.session.remove([stateKey, reportKey]);
    const policy = await readPolicy();
    if (
      policy.mode !== "off" &&
      (policy.mode === "timer" ||
        policy.rules.some((r) => r.enabled && r.trigger !== "protect")) &&
      (await enabled())
    )
      await chrome.alarms.create(policyKey, { periodInMinutes: 1 });
  }
  chrome.storage.local.onChanged.addListener((changes) => {
    if (policyKey in changes) run(reconcile);
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== policyKey) return;
    run(async () => {
      const policy = await readPolicy();
      if (policy.mode === "off" || !(await enabled())) return reconcile();
      await check(policy, false);
    });
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      message.type !== "autoDiscardPreview" ||
      !("policy" in message) ||
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      !sender.tab ||
      sender.tab.incognito ||
      sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("options.html")
    )
      return;
    const policy = parsePolicy(message.policy);
    if (!policy) return;
    void enabled()
      .then((ok) => (ok ? check(policy, true) : undefined))
      .then(respond, () => {
        respond();
      });
    return true;
  });
  return reconcile;
}
