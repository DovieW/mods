import type { Row } from "../domain/layout";

// Local display only. Never add these hints to scope.names or the sorting input.
export function windowLabels(
  rows: Row[],
  current: number,
  labels: Record<number, string> = {},
) {
  const windows = [...new Set(rows.map((row) => row.win))];
  const pins = new Map<number, Set<string>>();
  const count = new Map<string, number>();
  const active = new Map<number, string>();
  for (const row of rows) {
    if (!row.pinned && !row.active) continue;
    const url = URL.parse(row.url);
    if (!url || !["http:", "https:"].includes(url.protocol)) continue;
    const host = url.hostname.replace(/^www\./, "");
    if (row.active) active.set(row.win, host);
    if (!row.pinned) continue;
    const hosts = pins.get(row.win) ?? new Set<string>();
    if (hosts.has(host)) continue;
    hosts.add(host);
    pins.set(row.win, hosts);
    count.set(host, (count.get(host) ?? 0) + 1);
  }
  const hints = new Map(
    windows.map((id) => {
      const hosts = [...(pins.get(id) ?? [])].sort(
        (a, b) => (count.get(a) ?? 0) - (count.get(b) ?? 0),
      );
      const extra = hosts.length > 3 ? ` +${hosts.length - 3}` : "";
      return [
        id,
        hosts.length
          ? `Pinned · ${hosts.slice(0, 3).join(", ")}${extra}`
          : (active.get(id) ?? ""),
      ];
    }),
  );
  const number = (id: number) =>
    `Window ${windows.indexOf(id) + 1}${id === current ? " (current)" : ""}`;
  const name = (id: number) =>
    [number(id), labels[id]?.trim()].filter(Boolean).join(" · ");
  const description = (id: number) =>
    [name(id), hints.get(id)].filter(Boolean).join(" · ");
  return { windows, number, name, hints, description };
}
