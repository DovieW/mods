import type { CommandContext, Tab } from "../../../contracts/browser";
import type {
  DiscardPlan,
  DiscardSummary,
} from "../../../contracts/tab-discard";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { createContextService } from "../../../platform/chrome/context";
import { commandError } from "../../../core/actions/errors";
import {
  discardHostname,
  discardProtection,
  matchesDiscardHostname,
} from "../domain/discard";

type Port = Pick<BrowserPort, "tabs" | "windows" | "tabGroups">;

export async function parkActiveTab(
  chrome: Port,
  windowId: number,
  tabs: Tab[],
  targets: ReadonlySet<number>,
) {
  const collapsed = new Set(
    (await chrome.tabGroups.query({ windowId }))
      .filter((group) => group.collapsed)
      .map((group) => group.id),
  );
  // Avoid waking a discarded tab or expanding a collapsed group.
  const fallback = tabs.find(
    (tab) =>
      !targets.has(tab.id) && !tab.discarded && !collapsed.has(tab.groupId),
  );
  if (fallback) await chrome.tabs.update(fallback.id, { active: true });
  else
    await chrome.tabs.create({
      windowId,
      url: "chrome://newtab/",
      active: true,
    });
}

export function createBatchDiscard(
  chrome: Port,
  confirmed?: (count: number, incognito: boolean) => void,
) {
  const { normalWindows, safeGetTab } = createContextService(chrome);

  async function execute(
    incognito: boolean,
    planFor: (tabs: ReadonlyMap<number, Tab[]>) => DiscardPlan,
    guard?: () => Promise<boolean>,
    onDiscarded?: (id: number) => void,
  ): Promise<DiscardSummary> {
    const allowed = new Set(
      (await normalWindows())
        .filter((window) => window.incognito === incognito)
        .map((window) => window.id),
    );
    const skipped: Record<string, number> = {};
    const skip = (reason: string) => {
      skipped[reason] = (skipped[reason] ?? 0) + 1;
    };
    const byWindow = new Map<number, Tab[]>();
    for (const tab of await chrome.tabs.query({ windowType: "normal" })) {
      if (tab.incognito !== incognito || !allowed.has(tab.windowId)) continue;
      const group = byWindow.get(tab.windowId) ?? [];
      group.push(tab);
      byWindow.set(tab.windowId, group);
    }
    const plan = planFor(byWindow);
    const requested = new Map(plan.tabs.map((tab) => [tab.id, tab]));
    const targets = new Set(requested.keys());

    const accepted = new Map<number, { windowId: number; url: string }>();
    for (const [windowId, tabs] of byWindow) {
      const eligible = tabs.filter((tab) => {
        const expected = requested.get(tab.id);
        if (!expected) return false;
        requested.delete(tab.id);
        if (expected.url !== tab.url || expected.windowId !== windowId) {
          skip("Changed or moved");
          return false;
        }
        const reason = discardProtection(tab, plan);
        if (reason) skip(reason);
        return !reason;
      });
      if (eligible.some((tab) => tab.active)) {
        try {
          const live = await chrome.tabs.query({ windowId });
          const active = live.find((tab) => tab.active);
          if (
            active &&
            active.incognito === incognito &&
            eligible.some(
              ({ id, url }) => id === active.id && url === active.url,
            ) &&
            !discardProtection(active, plan)
          )
            await parkActiveTab(chrome, windowId, live, targets);
        } catch {
          // Retry no focus changes. Inactive targets in this window can still unload.
        }
      }
      for (let index = 0; index < eligible.length; index += 4) {
        await Promise.all(
          eligible.slice(index, index + 4).map(async (expected) => {
            const tab = await safeGetTab(expected.id);
            if (
              !tab ||
              tab.url !== expected.url ||
              tab.windowId !== windowId ||
              tab.incognito !== incognito
            ) {
              skip("Closed, changed, or moved");
              return;
            }
            const reason =
              discardProtection(tab, plan) ||
              (tab.active ? "Still active" : "");
            if (reason) {
              skip(reason);
              return;
            }
            try {
              const result = await chrome.tabs.discard(tab.id, guard);
              if (result?.discarded && result.url === tab.url) {
                accepted.set(result.id, { windowId, url: tab.url });
                return;
              }
            } catch {
              // Chrome may decline even if the tab appears eligible.
            }
            skip("Chrome declined");
          }),
        );
      }
    }
    if (requested.size)
      skipped["Closed or moved out of scope"] = requested.size;

    let discarded = 0;
    if (accepted.size) {
      const actual = await chrome.tabs.query({
        windowType: "normal",
        discarded: true,
      });
      for (const tab of actual) {
        const expected = accepted.get(tab.id);
        if (
          expected?.url === tab.url &&
          expected.windowId === tab.windowId &&
          tab.incognito === incognito
        ) {
          discarded++;
          onDiscarded?.(tab.id);
        }
      }
      const changed = accepted.size - discarded;
      if (changed) skipped["Reloaded, changed, or closed"] = changed;
    }
    confirmed?.(discarded, incognito);
    return { discarded, skipped };
  }

  async function discardDomain(
    context: CommandContext,
    includeSubdomains: boolean,
    invokedTab?: chrome.tabs.Tab,
  ) {
    const { active, window } = context;
    if (!active) throw commandError("no_tab");
    const source = invokedTab ?? active;
    const domain = discardHostname(source.url ?? "");
    if (!domain) throw commandError("no_web_url");
    if (
      source.id !== active.id ||
      source.url !== active.url ||
      source.windowId !== window.id ||
      active.pendingUrl
    )
      throw commandError("discard_source_changed");
    const result = await execute(window.incognito, (windows) => {
      const current = windows.get(window.id)?.find((tab) => tab.active);
      if (
        current?.id !== active.id ||
        current.url !== active.url ||
        current.pendingUrl
      )
        throw commandError("discard_source_changed");

      const tabs = [];
      for (const windowTabs of windows.values()) {
        for (const { id, windowId, url, discarded } of windowTabs) {
          if (
            !discarded &&
            matchesDiscardHostname(
              discardHostname(url),
              domain,
              includeSubdomains,
            )
          )
            tabs.push({ id, windowId, url });
        }
      }
      return {
        tabs,
        includeActive: true,
        includePinned: true,
        includeAudible: true,
      };
    });
    if (Object.keys(result.skipped).length)
      throw commandError("discard_partial");
  }

  return {
    discardBatch: (
      plan: DiscardPlan,
      incognito: boolean,
      guard?: () => Promise<boolean>,
      onDiscarded?: (id: number) => void,
    ) =>
      execute(
        incognito,
        (windows) => {
          const source = plan.popupSource;
          if (source) {
            const current = windows
              .get(source.windowId)
              ?.find((tab) => tab.active);
            if (
              current?.id !== source.id ||
              current.url !== source.url ||
              current.pendingUrl
            )
              throw commandError("discard_source_changed");
          }
          return plan;
        },
        guard,
        onDiscarded,
      ),
    discardDomain,
  };
}
