import { PERFORMANCE_PAGE } from "../../contracts/performance";
import { commandError } from "../../core/actions/errors";
import type { BrowserPort } from "../../platform/chrome/browser";
import type { listenerScope } from "../../platform/chrome/listeners";
import { createTabEvents } from "./adapters/events";
import { createProfiler } from "./adapters/profile";

export function createPerformance(api: BrowserPort) {
  const url = api.runtime.getURL(PERFORMANCE_PAGE);
  const events = createTabEvents(api);
  const profiler = createProfiler(api);

  async function open(windowId: number, incognito: boolean, active = true) {
    if (incognito) throw commandError("performance_private");
    const existing = (await api.tabs.query({ windowType: "normal" })).find(
      (tab) => !tab.incognito && tab.url.split("#", 1)[0] === url,
    );
    if (existing) {
      if (active) {
        await api.tabs.update(existing.id, { active: true });
        await api.windows.update(existing.windowId, { focused: true });
      }
    } else {
      await api.tabs.create({ windowId, url, active });
    }
  }
  return {
    open,
    async profile(tab: chrome.tabs.Tab | undefined) {
      await profiler.start(tab);
      if (tab) await open(tab.windowId, tab.incognito, false);
    },
    confirmed(count: number, incognito: boolean) {
      if (!incognito) events.track("confirmed", count);
    },
    register(scope: ReturnType<typeof listenerScope>) {
      events.register(scope, url);
      profiler.register(scope, url);
    },
  };
}
export { pagePerformance } from "./adapters/page-alert-settings";
export { registerPageAlertActions } from "./adapters/page-alert-worker";
export { registerRestoredTabs } from "./adapters/restored-tabs";
export { residentMemory } from "./adapters/resident";
