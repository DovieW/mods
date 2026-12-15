import {
  maxRefreshJobs,
  REFRESH_SCHEDULES_KEY as key,
  validRefreshSeconds,
  type RefreshJob,
} from "../../../contracts/tab-actions";
import {
  parseTabTarget,
  type DiscardTarget,
} from "../../../contracts/tab-discard";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type { TabLoads } from "../../../contracts/tab-load";
import { liveTab } from "./tab-batch";

const alarmName = "mods.tabRefresh";

function parseJobs(value: unknown) {
  const jobs = new Map<number, RefreshJob>();
  if (!Array.isArray(value)) return jobs;
  for (const raw of value.slice(0, maxRefreshJobs) as unknown[]) {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("tab" in raw) ||
      !("seconds" in raw) ||
      !("next" in raw) ||
      !validRefreshSeconds(raw.seconds) ||
      typeof raw.next !== "number" ||
      !Number.isFinite(raw.next)
    )
      continue;
    const tab = parseTabTarget(raw.tab);
    if (tab) jobs.set(tab.id, { tab, seconds: raw.seconds, next: raw.next });
  }
  return jobs;
}

export function createRefreshSchedules(api: BrowserPort, loads: TabLoads) {
  let stored: Promise<Map<number, RefreshJob>> | undefined;
  function read() {
    stored ??= api.storage.session.get(key).then(
      (data) => parseJobs(data[key]),
      (reason: unknown) => {
        stored = undefined;
        throw reason;
      },
    );
    return stored;
  }

  async function arm(jobs: Map<number, RefreshJob>) {
    if (!jobs.size) {
      await api.alarms.clear(alarmName);
      return;
    }
    const earliest = Math.min(...[...jobs.values()].map(({ next }) => next));
    const alarm = await api.alarms.get(alarmName);
    if (alarm?.scheduledTime === earliest) return;
    await api.alarms.create(alarmName, { when: earliest });
  }

  async function write(next: Map<number, RefreshJob>) {
    const before = await read();
    await arm(next);
    try {
      if (next.size)
        await api.storage.session.set({ [key]: [...next.values()] });
      else await api.storage.session.remove(key);
      stored = Promise.resolve(next);
    } catch (error) {
      await arm(before).catch(() => {});
      throw error;
    }
  }

  async function expire(snapshot: Map<number, RefreshJob>, now: number) {
    const next = new Map(snapshot);
    for (const [id, job] of snapshot) {
      if (job.next > now) continue;
      const tab = await liveTab(api, job.tab, false);
      if (!tab) {
        next.delete(id);
        continue;
      }
      next.set(id, { ...job, next: now + job.seconds * 1_000 });
    }
    await write(next);
    for (const [id, job] of snapshot) {
      if (job.next > now || !next.has(id)) continue;
      const tab = await liveTab(api, job.tab, false);
      if (
        tab &&
        !tab.discarded &&
        !tab.frozen &&
        tab.status !== "loading" &&
        tab.mutedInfo?.reason !== "capture"
      )
        await loads.reload(tab, job.next).catch(() => {});
    }
  }

  return {
    alarmName,
    async list() {
      return [...(await read()).values()].sort((a, b) => a.next - b.next);
    },
    async restore() {
      await arm(await read());
    },
    async start(target: DiscardTarget, seconds: number) {
      const tab = await liveTab(api, target, false);
      if (!tab || tab.discarded)
        throw Error("Choose a loaded tab and try again.");
      const next = new Map(await read());
      if (!next.has(tab.id) && next.size >= maxRefreshJobs)
        throw Error(`You can schedule up to ${maxRefreshJobs} tabs.`);
      if (next.has(tab.id)) await loads.cancelScheduled(tab.id);
      next.set(tab.id, {
        tab: { id: target.id, windowId: target.windowId, url: target.url },
        seconds,
        next: Date.now() + seconds * 1_000,
      });
      await write(next);
    },
    async stop(id: number, expected?: DiscardTarget) {
      const jobs = await read();
      const job = jobs.get(id);
      if (
        !job ||
        (expected &&
          (expected.url !== job.tab.url ||
            expected.windowId !== job.tab.windowId))
      )
        return;
      const next = new Map(jobs);
      next.delete(id);
      await loads.cancelScheduled(id);
      await write(next);
    },
    async stopAll() {
      await loads.cancelScheduled();
      if ((await read()).size) await write(new Map());
      else await api.alarms.clear(alarmName);
    },
    async tick() {
      const now = Date.now();
      const jobs = await read();
      if (![...jobs.values()].some(({ next }) => next <= now)) {
        await arm(jobs);
        return;
      }
      await expire(jobs, now);
    },
  };
}
