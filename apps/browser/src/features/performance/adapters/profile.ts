import {
  PROFILE_DURATION_KEY,
  PROFILE_KEY,
  profileDuration,
  type Profile,
  type ProfileMetrics,
} from "../../../contracts/performance";
import { commandError } from "../../../core/actions/errors";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type { listenerScope } from "../../../platform/chrome/listeners";
import { observePage } from "./observe-page";

function profileMetrics(raw: unknown): ProfileMetrics | undefined {
  if (!raw || typeof raw !== "object") return;
  const number = (value: unknown) =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
      ? value
      : null;
  const read = (key: string) => number(Reflect.get(raw, key));
  const elapsed = read("elapsed");
  if (elapsed === null || elapsed > 120_000) return;
  const nav: unknown = Reflect.get(raw, "navigation");
  const timing = (key: string) =>
    nav && typeof nav === "object" ? number(Reflect.get(nav, key)) : null;
  const response = timing("response");
  const dom = timing("dom");
  const load = timing("load");
  return {
    elapsed,
    navigation:
      response !== null && dom !== null && load !== null
        ? { response, dom, load }
        : null,
    firstPaint: read("firstPaint"),
    firstContentfulPaint: read("firstContentfulPaint"),
    largestContentfulPaint: read("largestContentfulPaint"),
    layoutShift: read("layoutShift"),
    longTasks: read("longTasks"),
    longTaskMs: read("longTaskMs"),
    slowestTask: read("slowestTask"),
    inputCount: read("inputCount"),
    slowestInput: read("slowestInput"),
  };
}

export function createProfiler(api: BrowserPort) {
  let pending: Promise<unknown> = Promise.resolve();
  function serial<T>(task: () => Promise<T>) {
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
  }
  const read = async (): Promise<Profile | undefined> =>
    (await api.storage.session.get(PROFILE_KEY))[PROFILE_KEY] as
      Profile | undefined;
  const save = (profile: Profile) =>
    api.storage.session.set({ [PROFILE_KEY]: profile });

  function start(tab: chrome.tabs.Tab | undefined) {
    return serial(async () => {
      if (
        !tab?.id ||
        tab.incognito ||
        tab.pendingUrl ||
        !/^https?:/.test(tab.url ?? "")
      )
        throw commandError("profile_web_tab");
      const current = await read();
      if (
        current &&
        !current.ended &&
        Date.now() < current.started + current.seconds * 1000 + 3000
      )
        throw commandError("profile_busy");
      const seconds = profileDuration(
        (await api.storage.local.get(PROFILE_DURATION_KEY))[
          PROFILE_DURATION_KEY
        ],
      );
      const profile: Profile = {
        token: crypto.randomUUID(),
        tabId: tab.id,
        started: Date.now(),
        seconds,
      };
      try {
        const [injection] = await api.scripting.executeScript({
          target: { tabId: tab.id },
          func: observePage,
          args: [profile.token, seconds],
          injectImmediately: true,
        });
        if (!injection?.documentId) throw commandError("profile_permission");
        profile.documentId = injection.documentId;
      } catch {
        throw commandError("profile_permission");
      }
      await save(profile);
    });
  }

  function register(
    scope: ReturnType<typeof listenerScope>,
    dashboardUrl: string,
  ) {
    let currentTab: number | undefined;
    // Resolve the target lazily after worker suspension, only for terminal events.
    let hasProfile = true;
    function terminal(tabId: number, ended: "navigation" | "closed") {
      if (!hasProfile || (currentTab !== undefined && tabId !== currentTab))
        return;
      void serial(async () => {
        const profile = await read();
        if (profile && profile.tabId === tabId && !profile.ended) {
          await save({ ...profile, ended });
          hasProfile = false;
        } else {
          hasProfile = Boolean(profile && !profile.ended);
          currentTab = profile?.tabId;
        }
      }).catch(() => {});
    }
    scope.listen(api.storage.onChanged, (changes, area) => {
      if (area !== "session" || !changes[PROFILE_KEY]) return;
      const profile = changes[PROFILE_KEY].newValue as Profile | undefined;
      currentTab = profile?.tabId;
      hasProfile = Boolean(profile && !profile.ended);
    });
    scope.listen(api.tabs.onRemoved, (tabId) => {
      terminal(tabId, "closed");
    });
    scope.listen(api.tabs.onReplaced, (_newId, oldId) => {
      terminal(oldId, "closed");
    });
    scope.listen(api.tabs.onUpdated, (tabId, change) => {
      if (change.status === "loading" || change.discarded === true)
        terminal(tabId, "navigation");
    });
    scope.listen(api.runtime.onMessage, (raw: unknown, sender, respond) => {
      if (
        !raw ||
        typeof raw !== "object" ||
        !("type" in raw) ||
        sender.id !== api.runtime.id ||
        sender.tab?.incognito
      )
        return false;
      if (raw.type === "mods.performance.stop") {
        if (sender.url?.split("#", 1)[0] !== dashboardUrl || !sender.tab)
          return false;
        // The page observer replies separately so stop never waits on its own result message.
        void serial(async () => {
          const profile = await read();
          if (!profile || profile.ended || !profile.documentId) return false;
          await api.tabs.sendMessage(
            profile.tabId,
            { type: raw.type, token: profile.token },
            { documentId: profile.documentId },
          );
          const latest = await read();
          if (latest?.token === profile.token && !latest.ended)
            await save({ ...latest, ended: "stopped" });
          return true;
        }).then(
          (ok) => {
            respond({ ok });
          },
          () => {
            respond({ ok: false });
          },
        );
        return true;
      }
      if (
        raw.type !== "mods.performance.result" ||
        sender.frameId !== 0 ||
        !sender.tab ||
        !("token" in raw) ||
        typeof raw.token !== "string" ||
        !("metrics" in raw) ||
        !("reason" in raw) ||
        !["completed", "stopped", "navigation"].includes(String(raw.reason))
      )
        return false;
      const metrics = profileMetrics(raw.metrics);
      if (!metrics) return false;
      const reason = raw.reason as "completed" | "stopped" | "navigation";
      void serial(async () => {
        const profile = await read();
        if (
          profile?.token !== raw.token ||
          profile?.tabId !== sender.tab?.id ||
          !profile?.documentId ||
          profile.documentId !== sender.documentId ||
          profile.metrics
        )
          return;
        await save({ ...profile, ended: profile.ended ?? reason, metrics });
      }).then(
        () => {
          respond({ ok: true });
        },
        () => {
          respond({ ok: false });
        },
      );
      return true;
    });
  }
  return { start, register };
}
