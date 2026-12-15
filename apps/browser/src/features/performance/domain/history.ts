import type { Sample, TabEvent } from "../../../contracts/performance";

export function mergeSamples(
  previous: Sample[],
  added: Sample[],
  since: number,
) {
  const samples = new Map<number, Sample>();
  for (const list of [previous, added]) {
    for (const sample of list)
      if (sample.at >= since) samples.set(sample.at, sample);
  }
  return [...samples.values()].sort((a, b) => a.at - b.at);
}

export function nearest<T extends { at: number }>(items: T[], at: number) {
  let lower = 0,
    upper = items.length;
  while (lower < upper) {
    const middle = (lower + upper) >>> 1;
    if ((items[middle]?.at ?? Infinity) < at) lower = middle + 1;
    else upper = middle;
  }
  const before = items[lower - 1],
    after = items[lower];
  return before && after
    ? at - before.at <= after.at - at
      ? before
      : after
    : (before ?? after);
}

export function eventTotals(events: TabEvent[]) {
  return events.reduce(
    (total, event) => ({
      discarded: total.discarded + event.discarded,
      reactivated: total.reactivated + event.reactivated,
      confirmed: total.confirmed + event.confirmed,
    }),
    { discarded: 0, reactivated: 0, confirmed: 0 },
  );
}

export function percent(value: number | null, maximum: number | null) {
  return value !== null && maximum ? (100 * value) / maximum : null;
}
