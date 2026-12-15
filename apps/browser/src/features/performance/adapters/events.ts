import {
  HISTORY_MS,
  HOUR_MS,
  TAB_EVENT_PREFIX,
  TAB_TRACKING_KEY,
  type TabEvent,
} from "../../../contracts/performance";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type { listenerScope } from "../../../platform/chrome/listeners";

const indexKey = "mods.performance.hours";
type Kind = Exclude<keyof TabEvent, "at">;

export function createTabEvents(api: BrowserPort) {
  let enabled: Promise<boolean> | undefined;
  let pending = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let batch = new Map<number, TabEvent>();
  let savedHours: number[] | undefined;
  const enqueue = (task: () => Promise<void>) => {
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
  };

  async function flush(rows: Map<number, TabEvent>) {
    if (!(await enabled)) return;
    const hours = new Set(
      [...rows.keys()].map((at) => Math.floor(at / HOUR_MS)),
    );
    const keys = [...hours].map((hour) => `${TAB_EVENT_PREFIX}${hour}`);
    const stored = await api.storage.local.get([...keys, indexKey]);
    const updated: Record<string, TabEvent[] | number[]> = {};
    for (const [at, delta] of rows) {
      const key = `${TAB_EVENT_PREFIX}${Math.floor(at / HOUR_MS)}`;
      const existing = (updated[key] ?? stored[key] ?? []) as TabEvent[];
      updated[key] = existing;
      const row = existing.find((event) => event.at === at);
      if (!row) existing.push(delta);
      else {
        row.discarded += delta.discarded;
        row.reactivated += delta.reactivated;
        row.confirmed += delta.confirmed;
      }
    }
    const cutoff = Math.floor((Date.now() - HISTORY_MS) / HOUR_MS);
    const prior =
      savedHours ?? (stored[indexKey] as number[] | undefined) ?? [];
    const expired = prior.filter((hour) => hour < cutoff);
    const next = [
      ...new Set([...prior.filter((hour) => hour >= cutoff), ...hours]),
    ];
    if (expired.length)
      await api.storage.local.remove(
        expired.map((hour) => `${TAB_EVENT_PREFIX}${hour}`),
      );
    if (next.length !== prior.length || expired.length)
      updated[indexKey] = next;
    await api.storage.local.set(updated);
    savedHours = next;
  }

  function track(kind: Kind, count: number) {
    if (!count) return;
    enabled ??= api.storage.local.get(TAB_TRACKING_KEY).then(
      (values) => values[TAB_TRACKING_KEY] === true,
      () => {
        enabled = undefined;
        return false;
      },
    );
    const setting = enabled;
    void setting
      .then(async (active) => {
        if (!active || (setting !== enabled && !(await enabled))) return;
        const at = Math.floor(Date.now() / 60_000) * 60_000;
        const row = batch.get(at) ?? {
          at,
          discarded: 0,
          reactivated: 0,
          confirmed: 0,
        };
        row[kind] += count;
        batch.set(at, row);
        timer ??= setTimeout(() => {
          const rows = batch;
          batch = new Map();
          timer = undefined;
          void enqueue(() => flush(rows)).catch(() => {});
        }, 150);
      })
      .catch(() => {});
  }

  function register(
    scope: ReturnType<typeof listenerScope>,
    dashboardUrl: string,
  ) {
    scope.listen(api.storage.onChanged, (changes, area) => {
      const change = changes[TAB_TRACKING_KEY];
      if (area === "local" && change)
        enabled = Promise.resolve(change.newValue === true);
    });
    scope.listen(api.tabs.onUpdated, (_id, change, tab) => {
      if (!tab.incognito && typeof change.discarded === "boolean")
        track(change.discarded ? "discarded" : "reactivated", 1);
    });
    scope.listen(api.runtime.onMessage, (raw: unknown, sender, respond) => {
      if (
        !raw ||
        typeof raw !== "object" ||
        !("type" in raw) ||
        raw.type !== "mods.performance.clear-events" ||
        sender.id !== api.runtime.id ||
        sender.url?.split("#", 1)[0] !== dashboardUrl ||
        !sender.tab ||
        sender.tab.incognito
      )
        return false;
      clearTimeout(timer);
      timer = undefined;
      batch.clear();
      void enqueue(async () => {
        const hours = (await api.storage.local.get(indexKey))[indexKey] as
          number[] | undefined;
        await api.storage.local.remove([
          indexKey,
          ...(hours ?? []).map((hour) => `${TAB_EVENT_PREFIX}${hour}`),
        ]);
        savedHours = [];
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
  return { track, register };
}
