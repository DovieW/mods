import { registerAutoDiscard } from "./auto-discard";
import { parseTabActionsRequest } from "../../../contracts/tab-actions";
import type { TabLoads } from "../../../contracts/tab-load";
import { createBrowserPort } from "../../../platform/chrome/browser";
import { createRefreshSchedules } from "./refresh-schedules";
import { executeTabBatch } from "./tab-batch";

export function registerTabActions(
  tabsEnabled: () => Promise<boolean>,
  watchPreference: (change: () => void) => () => void,
  loads: TabLoads,
  memory: Parameters<typeof registerAutoDiscard>[2],
  discard: Parameters<typeof registerAutoDiscard>[3],
) {
  const schedules = createRefreshSchedules(createBrowserPort(chrome), loads);
  let pending = Promise.resolve<unknown>(undefined);
  function queue<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.catch(() => undefined);
    return result;
  }
  async function reconcile() {
    await syncAuto();
    if (await tabsEnabled()) await schedules.restore();
    else await schedules.stopAll();
  }
  function run(operation: () => Promise<unknown>) {
    void queue(operation).catch(() => {
      console.error("Browser Mods: Tab action could not finish.");
    });
  }
  const syncAuto = registerAutoDiscard(
    tabsEnabled,
    async () => (await schedules.list()).map((job) => job.tab.id),
    memory,
    discard,
    run,
  );
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== schedules.alarmName) return;
    run(async () => {
      if (await tabsEnabled()) await schedules.tick();
      else await schedules.stopAll();
    });
  });
  chrome.tabs.onRemoved.addListener((id) => {
    run(() => schedules.stop(id));
  });
  chrome.tabs.onReplaced.addListener((_next, old) => {
    run(() => schedules.stop(old));
  });
  chrome.runtime.onStartup.addListener(() => {
    run(reconcile);
  });
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason !== "install") run(reconcile);
  });
  watchPreference(() => {
    run(syncAuto);
    run(async () => {
      if (!(await tabsEnabled())) await schedules.stopAll();
    });
  });
  chrome.runtime.onMessage.addListener((raw: unknown, sender, send) => {
    if (
      sender.id !== chrome.runtime.id ||
      !sender.tab ||
      sender.frameId !== 0 ||
      sender.url?.split(/[?#]/, 1)[0] !==
        chrome.runtime.getURL("options.html") ||
      !raw ||
      typeof raw !== "object" ||
      !("type" in raw) ||
      raw.type !== "mods.tabActions" ||
      !("request" in raw)
    )
      return false;
    const request = parseTabActionsRequest(raw.request);
    if (!request) return false;
    const privateMode = sender.tab.incognito;
    void queue(async () => {
      if (!(await tabsEnabled()))
        throw Error("Enable Tabs & windows to use Tab Actions.");
      if (request.action === "list-refresh")
        return privateMode ? [] : schedules.list();
      if (
        request.action === "start-refresh" ||
        request.action === "stop-refresh"
      ) {
        if (privateMode)
          throw Error(
            "Refresh schedules are available in regular Chrome windows.",
          );
        if (request.action === "start-refresh")
          await schedules.start(request.tab, request.seconds);
        else await schedules.stop(request.tab.id, request.tab);
        return schedules.list();
      }
      return executeTabBatch(request.action, request.tabs, privateMode, loads);
    }).then(
      (result) => {
        send({ ok: true, result });
      },
      (reason: unknown) => {
        send({
          error:
            reason instanceof Error
              ? reason.message
              : "Could not finish the tab action.",
        });
      },
    );
    return true;
  });
}
