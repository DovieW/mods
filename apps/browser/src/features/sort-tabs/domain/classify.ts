export type Topic = { name: string; description: string };
export type Item = {
  id: number;
  win: number;
  title: string;
  url: string;
  group: string;
  note?: string;
  windowName?: string;
  groupId?: number;
};
export type Result = { topics: Topic[]; assignments: Record<number, number> };
export type Model = {
  discover: (
    items: Item[],
    prior: Topic[],
    examples: Item[],
    direct: boolean,
  ) => Promise<(Topic & { ids: number[] })[]>;
  choose: (
    items: Item[],
    choices: (item: Item) => { value: string; description: string }[],
  ) => Promise<string[]>;
};
function clean(value: string) {
  return value
    .replace(/https?:\/\/[^/\s]+@/gi, "https://")
    .replace(/[?#]\S*/g, "")
    .replace(
      /\b(?:bearer|password|token|secret|key)\s*[:= ]\s*\S+|\b[\w-]{28,}\b/gi,
      "…",
    )
    .slice(0, 180);
}
export function sanitize(item: Item): Item | null {
  if (!URL.canParse(item.url)) return null;
  const u = new URL(item.url);
  if (!/^https?:$/.test(u.protocol)) return null;
  const path = u.pathname
    .replace(
      /\/(auth|reset|invite|token|secret|password|verify|callback|key)\/.*$/i,
      "/$1/…",
    )
    .replace(/\/[^/]*(?:%40|%3f|%23|%3d)[^/]*/gi, "/…");
  return {
    id: item.id,
    win: item.win,
    title: clean(item.title),
    group: clean(item.group),
    ...(item.note ? { note: clean(item.note) } : {}),
    ...(item.windowName ? { windowName: clean(item.windowName) } : {}),
    url: u.hostname + clean(path),
  };
}
export function needsContext(t: Item) {
  return (
    !t.note &&
    (!t.title.trim() ||
      /^(untitled|new tab|loading[.…]*|https?:\/\/\S+|(?:www\.)?[a-z0-9.-]+\.[a-z]{2,})$/i.test(
        t.title.trim(),
      ))
  );
}
export async function classify(
  items: Item[],
  model: Model,
  saved: Topic[] = [],
  direct = false,
): Promise<Result> {
  const assignments: Record<number, number> = {};
  const topics: Topic[] = [];
  for (const t of items) if (needsContext(t)) assignments[t.id] = -1;
  items = items.filter((t) => !needsContext(t));
  if (!items.length) return { topics, assignments };
  function add(topic: Topic) {
    const found = topics.findIndex(
      (t) => t.name.toLowerCase() === topic.name.toLowerCase(),
    );
    if (found >= 0) return found;
    topics.push({ name: topic.name, description: topic.description });
    return topics.length - 1;
  }
  if (saved.length > 254)
    throw Error("Choose a smaller category set (up to 254 categories).");
  const initial = saved.length
    ? saved
    : await model.discover(items, [], [], direct);
  for (const t of initial) {
    const index = add(t);
    if (direct && "ids" in t)
      for (const id of t.ids as number[]) assignments[id] = index;
  }
  if (direct) return { topics, assignments };
  const none = {
    value: "none",
    description: "No good match. Leave uncategorized.",
  };
  async function assign(rows: Item[]) {
    const choices = topics.map((t, i) => ({
      value: String(i),
      description: t.name + " — " + t.description,
    }));
    for (let i = 0; i < rows.length; i += 32) {
      const batch = rows.slice(i, i + 32);
      const answers = await model.choose(batch, () => [...choices, none]);
      batch.forEach((row, j) => {
        assignments[row.id] = answers[j] === "none" ? -1 : Number(answers[j]);
      });
    }
  }
  await assign(items);
  const unmatched = items.filter((t) => assignments[t.id] === -1);
  if (unmatched.length < 2) return { topics, assignments };
  const clusters = new Map<number, Item[]>();
  for (let i = 0; i < unmatched.length; i += 24) {
    const batch = unmatched.slice(i, i + 24);
    const answers = await model.choose(batch, (item) =>
      [
        ...unmatched
          .slice(0, unmatched.indexOf(item))
          .slice(-254)
          .map((t) => ({
            value: String(t.id),
            description: [t.title, t.url, t.group].join(" ").slice(0, 220),
          })),
        none,
      ].concat(
        item === unmatched[0]
          ? [{ value: "first", description: "Start a new cluster" }]
          : [],
      ),
    );
    batch.forEach((item, j) => {
      const cluster = clusters.get(Number(answers[j])) ?? [];
      cluster.push(item);
      clusters.set(item.id, cluster);
    });
  }
  const before = topics.length;
  for (const cluster of new Set(clusters.values())) {
    if (cluster.length < 2 || topics.length >= 100) continue;
    const examples = topics.flatMap((_, i) =>
      items
        .filter((t) => assignments[t.id] === i)
        .slice(0, 2)
        .map((t) => ({ ...t, group: topics[i]?.name ?? "" })),
    );
    const [topic] = await model.discover(cluster, topics, examples, false);
    if (topic) {
      const index = add(topic);
      for (const t of cluster) assignments[t.id] = index;
    }
  }
  if (topics.length > before)
    await assign(unmatched.filter((t) => assignments[t.id] === -1));
  return { topics, assignments };
}
