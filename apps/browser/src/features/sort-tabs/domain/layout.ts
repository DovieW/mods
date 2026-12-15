import { sanitize, type Item, type Result } from "./classify";
export type Settings = {
  priority: boolean;
  groupHints: boolean;
  windowHints: boolean;
  names: boolean;
  prefix: "Off" | "Short" | "Full";
  all: boolean;
  pooled: boolean;
  groups: boolean;
  move: boolean;
  existing: "keep" | "regroup" | "exclude";
};
export const defaults: Settings = {
  priority: false,
  groupHints: true,
  windowHints: true,
  names: false,
  prefix: "Off",
  all: false,
  pooled: true,
  groups: true,
  move: false,
  existing: "keep",
};
export type Row = Item & {
  gid: number;
  color: chrome.tabGroups.TabGroup["color"];
  collapsed: boolean;
  pinned: boolean;
  split: number;
  pending: boolean;
  active: boolean;
};
export type Scope = {
  includedGroups: number[];
  excluded: number[];
  notes: Record<number, string>;
  names: Record<number, string>;
  context: string;
};
export const emptyScope: Scope = {
  includedGroups: [],
  excluded: [],
  notes: {},
  names: {},
  context: "",
};
export type Plan = Result & {
  scope?: Scope;
  rows: Row[];
  current: number;
  settings: Settings;
  destinations: Record<number, number>;
};
export function inputs(
  rows: Row[],
  current: number,
  s: Settings,
  scope = emptyScope,
) {
  const locked = new Set(
    rows
      .filter((t) => t.pending || t.split >= 0 || t.pinned || !sanitize(t))
      .map((t) => t.gid),
  );
  const included = new Set(scope.includedGroups);
  const skip = new Set(scope.excluded);
  const gids = [...new Set(rows.map((t) => t.gid))];
  return rows
    .filter(
      (t) =>
        !skip.has(t.id) &&
        !t.pending &&
        t.split < 0 &&
        !t.pinned &&
        (t.gid < 0 ||
          ((s.existing !== "exclude" || included.has(t.gid)) &&
            !locked.has(t.gid))) &&
        (s.pooled || s.all || t.win === current),
    )
    .map((t) => {
      const item = sanitize({
        ...t,
        group: s.groupHints ? t.group : "",
        note: scope.notes[t.id] ?? "",
        windowName: s.names ? (scope.names[t.win] ?? "") : "",
      });
      if (item && s.groupHints && t.gid >= 0)
        item.groupId = gids.indexOf(t.gid) + 1;
      return item;
    })
    .filter((t) => t !== null);
}
export function eligible(t: Row, p: Plan) {
  return (
    (p.settings.all || t.win === p.current) &&
    (t.gid < 0 || p.settings.existing === "regroup") &&
    !p.scope?.excluded.includes(t.id) &&
    Object.hasOwn(p.assignments, t.id)
  );
}
export function destinations(p: Plan) {
  const result: Record<number, number> = {};
  if (!p.settings.move || !p.settings.all || !p.settings.pooled) return result;
  p.topics.forEach((_, i) => {
    const counts = new Map<number, number>();
    for (const t of p.rows)
      if (!p.scope?.excluded.includes(t.id) && p.assignments[t.id] === i)
        counts.set(t.win, (counts.get(t.win) ?? 0) + 1);
    const winner = [...counts].sort(
      ([a, x], [b, y]) =>
        y -
        x +
        Number(b === p.current && x === y) -
        Number(a === p.current && x === y),
    )[0];
    if (winner) result[i] = winner[0];
  });
  return result;
}
export function layout(p: Plan) {
  const blocks = new Map<
    string,
    { win: number; topic: number; ids: number[] }
  >();
  for (const t of p.rows) {
    if (!eligible(t, p)) continue;
    const topic = p.assignments[t.id] ?? -1;
    if (topic < 0) continue;
    const win = p.destinations[topic] ?? t.win;
    const key = String(win) + "/" + String(topic);
    const block = blocks.get(key) ?? { win, topic, ids: [] };
    block.ids.push(t.id);
    blocks.set(key, block);
  }
  return [...blocks.values()].sort(
    (a, b) => a.win - b.win || a.topic - b.topic,
  );
}

export function references(pool: Item[], s: Settings) {
  const wins = [...new Set(pool.map((t) => t.win))];
  return pool.map((t, i) => ({
    ...t,
    id: i + 1,
    win: s.windowHints ? wins.indexOf(t.win) + 1 : 0,
  }));
}
export function prefix(name: string, mode: Settings["prefix"]) {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const short =
    words.length > 1
      ? words
          .map((w) => Array.from(w)[0])
          .join("")
          .slice(0, 6)
          .toUpperCase()
      : Array.from(name).slice(0, 5).join("");
  return mode === "Off" ? "" : "[" + (mode === "Short" ? short : name) + "] ";
}
