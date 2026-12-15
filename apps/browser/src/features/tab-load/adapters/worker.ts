import type { Tab } from "../../../contracts/browser";
import {
  parseTabTarget,
  type DiscardTarget,
} from "../../../contracts/tab-discard";
import type { TabLoads, TabRuleNavigation } from "../../../contracts/tab-load";
import type { BrowserPort } from "../../../platform/chrome/browser";
import { loadSettingsKey, readLoadSettings } from "../domain/settings";
import { getLoadSettings } from "./settings";

const queueKey = "mods.tabLoad.queue.v1";
const alarmName = "mods.tabLoad.resume";
const maxJobs = 1024;
const reservationMs = 1500;

type ExistingLoad = { schedule?: number } | { navigation: TabRuleNavigation };
type Job = DiscardTarget & { incognito: boolean } & (
    { waiting: string } | ExistingLoad
  );

function webAddress(value: string) {
  const address = URL.parse(value);
  return (
    !!address &&
    ["https:", "http:"].includes(address.protocol) &&
    !address.username &&
    !address.password
  );
}

function canReload(tab: Tab) {
  return (
    webAddress(tab.url) &&
    !tab.pendingUrl &&
    !tab.discarded &&
    !tab.frozen &&
    tab.status !== "loading" &&
    tab.mutedInfo?.reason !== "capture"
  );
}

export function registerTabLoads(
  api: BrowserPort,
  allowNavigation: (
    source: string,
    rule: TabRuleNavigation,
  ) => Promise<boolean>,
): TabLoads {
  const waitingPage = api.runtime.getURL("tab-wait.html");
  const holds = [0, 0];
  const reservations = new Map<number, { until: number; incognito: boolean }>();
  let jobs: Job[] = [];
  let ready: Promise<void> | undefined;
  let loaded = false;
  let persisted = false;
  let settings: Promise<ReturnType<typeof readLoadSettings>> | undefined;
  let pending = Promise.resolve<unknown>(undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = 0;
  let safetyAlarm = false;

  function enqueue<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.catch(() => undefined);
    return result;
  }

  function restore() {
    ready ??= api.storage.session.get(queueKey).then(
      (stored) => {
        const snapshot: unknown = stored[queueKey];
        if (snapshot && typeof snapshot === "object") {
          persisted = true;
          if ("holds" in snapshot && Array.isArray(snapshot.holds)) {
            for (let i = 0; i < holds.length; i++) {
              const time: unknown = snapshot.holds[i];
              if (typeof time === "number" && Number.isFinite(time))
                holds[i] = time;
            }
          }
          if ("jobs" in snapshot && Array.isArray(snapshot.jobs)) {
            for (const item of snapshot.jobs.slice(0, maxJobs) as unknown[]) {
              const target = parseTabTarget(item);
              if (
                !target ||
                !webAddress(target.url) ||
                !item ||
                typeof item !== "object" ||
                !("incognito" in item) ||
                typeof item.incognito !== "boolean"
              )
                continue;
              if ("waiting" in item) {
                if (
                  typeof item.waiting === "string" &&
                  /^[\w-]{36}$/.test(item.waiting)
                )
                  jobs.push({
                    ...target,
                    incognito: item.incognito,
                    waiting: item.waiting,
                  });
                continue;
              }
              if ("navigation" in item) {
                const navigation = item.navigation;
                if (
                  navigation &&
                  typeof navigation === "object" &&
                  "ruleId" in navigation &&
                  typeof navigation.ruleId === "string" &&
                  "destination" in navigation &&
                  typeof navigation.destination === "string" &&
                  webAddress(navigation.destination)
                )
                  jobs.push({
                    ...target,
                    incognito: item.incognito,
                    navigation: {
                      ruleId: navigation.ruleId,
                      destination: navigation.destination,
                    },
                  });
                continue;
              }
              const schedule =
                "schedule" in item && typeof item.schedule === "number"
                  ? item.schedule
                  : undefined;
              jobs.push({
                ...target,
                incognito: item.incognito,
                ...(schedule === undefined ? {} : { schedule }),
              });
            }
          }
        }
        loaded = true;
      },
      (error: unknown) => {
        ready = undefined;
        throw error;
      },
    );
    return ready;
  }

  async function save(next: Job[]) {
    if (next.length || holds.some((time) => time > Date.now())) {
      await api.storage.session.set({ [queueKey]: { holds, jobs: next } });
      persisted = true;
    } else if (persisted) {
      await api.storage.session.remove(queueKey);
      persisted = false;
    }
    jobs = next;
  }

  function preferences() {
    settings ??= getLoadSettings().catch((error: unknown) => {
      settings = undefined;
      throw error;
    });
    return settings;
  }

  async function capacity(incognito: boolean) {
    const { limit, pause } = await preferences();
    const slot = Number(incognito);
    if ((holds[slot] ?? 0) > Date.now()) return false;
    const tabs = await api.tabs.query({
      status: "loading",
      windowType: "normal",
    });
    const loading = new Set(
      tabs
        .filter(
          (tab) =>
            tab.incognito === incognito &&
            !tab.url.startsWith(waitingPage) &&
            !tab.pendingUrl?.startsWith(waitingPage),
        )
        .map(({ id }) => id),
    );
    for (const [id, reserved] of reservations) {
      if (reserved.until <= Date.now()) reservations.delete(id);
      else if (reserved.incognito === incognito) loading.add(id);
    }
    if (loading.size >= limit) {
      // A new burst can start after a completed queue. Rechecks of an existing
      // queue should wait for capacity without repeatedly extending its hold.
      if (
        pause &&
        (!holds[slot] || !jobs.some((job) => job.incognito === incognito))
      )
        holds[slot] = Date.now() + pause * 1000;
      return false;
    }
    holds[slot] = 0;
    return loading.size + 1 === limit ? "last" : "room";
  }

  async function started(tab: Tab, place: "last" | "room", persistHold = true) {
    const { pause } = await preferences();
    reservations.set(tab.id, {
      until: Date.now() + reservationMs,
      incognito: tab.incognito,
    });
    if (place === "last" && pause) {
      holds[Number(tab.incognito)] = Date.now() + pause * 1000;
      if (persistHold) {
        await save(jobs).catch(() => {
          console.error("Browser Mods: Could not save the tab load hold.");
        });
      }
    }
  }

  async function target(job: Job) {
    const tab = await api.tabs.get(job.id).catch(() => undefined);
    if (!tab || tab.incognito !== job.incognito) return;
    if ("waiting" in job) {
      const expected = waitingPage + "#" + job.waiting;
      if ((tab.pendingUrl ?? tab.url) === expected) return tab;
    } else if (
      tab.windowId === job.windowId &&
      tab.url === job.url &&
      (!("navigation" in job) || tab.status === "complete") &&
      canReload(tab)
    ) {
      return tab;
    }
  }

  async function runJob(job: Job, tab: Tab) {
    if ("waiting" in job) {
      await api.tabs.update(tab.id, { url: job.url });
    } else if ("navigation" in job) {
      if (!(await allowNavigation(job.url, job.navigation))) return false;
      // The tab can change while checking the rule and its site access.
      if (!(await target(job))) return false;
      await api.tabs.update(tab.id, { url: job.navigation.destination });
    } else {
      await api.tabs.reload(tab.id);
    }
    return true;
  }

  async function drain() {
    await restore();
    if (!jobs.length) return;
    const { enabled } = await preferences();
    const limited = new Set<boolean>();
    for (const job of jobs) {
      if (limited.has(job.incognito)) continue;
      const tab = await target(job);
      const place =
        enabled && tab && !tab.active ? await capacity(job.incognito) : "room";
      if (!place) {
        limited.add(job.incognito);
        continue;
      }
      const remaining = jobs.filter(({ id }) => id !== job.id);
      // An existing tab keeps the same URL after a reload. Consume that intent
      // before starting it so a worker restart cannot repeat the reload.
      if (!tab || !("waiting" in job)) await save(remaining);
      if (!tab) continue;
      try {
        if ((await runJob(job, tab)) && enabled && !tab.active) {
          // A waiting navigation saves the rest of the queue after it starts.
          await started(tab, place, !("waiting" in job));
        }
      } catch {
        // A closed or changed tab can be rejected between validation and navigation.
        console.error("Browser Mods: Deferred tab load was declined.");
      }
      if ("waiting" in job) await save(remaining);
    }
  }

  async function arm() {
    const now = Date.now();
    const work = jobs.length > 0;
    const wakes = work
      ? [
          ...holds,
          ...[...reservations.values()].map(({ until }) => until),
        ].filter((time) => time > now)
      : [];
    const next = wakes.length ? Math.min(...wakes) : 0;
    if (due !== next) {
      if (timer !== undefined) clearTimeout(timer);
      due = next;
      timer = next
        ? setTimeout(() => {
            due = 0;
            timer = undefined;
            wake();
          }, next - now)
        : undefined;
    }
    if (next && !safetyAlarm) {
      const previous = await api.alarms.get(alarmName);
      if (!previous)
        await api.alarms.create(alarmName, {
          when: Math.max(next, Date.now() + 30_000),
        });
      safetyAlarm = true;
    } else if (!work && safetyAlarm) {
      await api.alarms.clear(alarmName);
      safetyAlarm = false;
    }
  }

  function wake() {
    void enqueue(async () => {
      try {
        await drain();
      } finally {
        await arm();
      }
    }).catch(() => {
      console.error("Browser Mods: Could not resume deferred tab loads.");
    });
  }

  api.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== alarmName) return;
    safetyAlarm = false;
    wake();
  });
  api.tabs.onUpdated.addListener((id, change) => {
    if (change.status) reservations.delete(id);
    if ((!loaded || jobs.length) && change.status === "complete") wake();
  });
  api.tabs.onRemoved.addListener((id) => {
    reservations.delete(id);
    if (!loaded || jobs.length) wake();
  });
  api.storage.local.onChanged.addListener((changes) => {
    if (!(loadSettingsKey in changes)) return;
    settings = Promise.resolve(
      readLoadSettings(changes[loadSettingsKey].newValue),
    );
    if (!loaded || jobs.length) wake();
  });
  api.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (
      message !== "mods.tabLoad.openNow" ||
      sender.id !== api.runtime.id ||
      sender.frameId !== 0 ||
      !sender.url?.startsWith(waitingPage + "#") ||
      sender.tab?.id === undefined
    )
      return;
    const id = sender.tab.id;
    void enqueue(async () => {
      await restore();
      const job = jobs.find(
        (item) =>
          item.id === id &&
          "waiting" in item &&
          waitingPage + "#" + item.waiting === sender.url,
      );
      const tab = job ? await target(job) : undefined;
      if (!job || !tab?.active) return false;
      await runJob(job, tab);
      await save(jobs.filter((item) => item.id !== id));
      await arm();
      return true;
    }).then(respond, () => {
      respond(false);
    });
    return true;
  });

  function loadExisting(tab: Tab, change: ExistingLoad) {
    return enqueue(async () => {
      const job = {
        id: tab.id,
        windowId: tab.windowId,
        url: tab.url,
        incognito: tab.incognito,
        ...change,
      };
      const live = await target(job);
      if (!live) return "skipped";
      if (live.active || !(await preferences()).enabled)
        return (await runJob(job, live)) ? "started" : "skipped";
      await restore();
      const existing = jobs.find(({ id }) => id === live.id);
      if (existing) {
        const same =
          "navigation" in job
            ? "navigation" in existing &&
              existing.navigation.ruleId === job.navigation.ruleId &&
              existing.navigation.destination === job.navigation.destination
            : !("navigation" in existing);
        return same ? "queued" : "skipped";
      }
      const place = await capacity(live.incognito);
      if (place && !jobs.some((item) => item.incognito === live.incognito)) {
        if (!(await runJob(job, live))) return "skipped";
        await started(live, place);
        return "started";
      }
      if (jobs.length >= maxJobs)
        throw Error("Too many tabs are waiting to load.");
      await save([...jobs, job]);
      await arm();
      if (place) wake();
      return "queued";
    });
  }

  return {
    async open(options, incognito) {
      const url = options.url;
      if (options.active !== false || !url || !webAddress(url))
        return api.tabs.create(options);
      return enqueue(async () => {
        if (!(await preferences()).enabled) return api.tabs.create(options);
        await restore();
        const place = await capacity(incognito);
        if (place && !jobs.some((job) => job.incognito === incognito)) {
          const tab = await api.tabs.create(options);
          await started(tab, place);
          return tab;
        }
        if (jobs.length >= maxJobs)
          throw Error("Too many tabs are waiting to load.");
        const waiting = crypto.randomUUID();
        const tab = await api.tabs.create({
          ...options,
          url: waitingPage + "#" + waiting,
        });
        try {
          await save([
            ...jobs,
            { id: tab.id, windowId: tab.windowId, url, incognito, waiting },
          ]);
          await arm();
          if (place) wake();
        } catch {
          if (!jobs.some(({ id }) => id === tab.id))
            return api.tabs.update(tab.id, { url });
          console.error("Browser Mods: Could not schedule deferred tab load.");
        }
        return tab;
      });
    },
    reload: (tab, schedule) =>
      loadExisting(tab, schedule === undefined ? {} : { schedule }),
    navigate: (tab, navigation) => loadExisting(tab, { navigation }),
    cancelScheduled(id) {
      return enqueue(async () => {
        await restore();
        const next = jobs.filter(
          (job) => !("schedule" in job) || (id !== undefined && job.id !== id),
        );
        if (next.length !== jobs.length) await save(next);
        await arm();
      });
    },
  };
}
