import { resume } from "./resume";
import {
  providerCredential,
  readAiProviderProfile,
} from "../../ai-provider/public";
import { classify, type Topic } from "../domain/classify";
import {
  destinations,
  references,
  emptyScope,
  eligible,
  inputs,
  type Settings,
  type Row,
  type Plan,
} from "../domain/layout";
async function connect(
  signal: AbortSignal,
  status: (message: string) => void,
  context: string,
  filter = false,
  priority = false,
) {
  const profile = await readAiProviderProfile();
  if (profile.settings.provider !== "openai")
    throw Error("Select OpenAI in AI provider to use Luna and Decisions.");
  const apiKey = await providerCredential(profile, signal);
  const [{ default: OpenAI }, { luna }] = await Promise.all([
    import("openai"),
    import("./model"),
  ]);
  const client = new OpenAI({
    apiKey,
    dangerouslyAllowBrowser: true,
    logLevel: "off",
    maxRetries: 1,
    timeout: 90000,
    fetchOptions: {
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    },
  });
  let calls = 0,
    tokens = 0;
  const model = luna(
    client,
    signal,
    (n) => {
      tokens += n;
      status(
        String(++calls) +
          " requests completed · " +
          tokens.toLocaleString() +
          " tokens",
      );
    },
    context,
    filter,
    priority,
  );
  return { model, client, profile };
}
type Status = (message: string) => void;
export async function run(
  rows: Row[],
  current: number,
  settings: Settings,
  saved: Topic[],
  signal: AbortSignal,
  status: Status,
  scope = emptyScope,
) {
  const { model, profile } = await connect(
    signal,
    status,
    scope.context,
    false,
    settings.priority,
  );
  const items = inputs(rows, current, settings, scope);
  const { cached, clear } = await resume(
    model,
    JSON.stringify([profile.id, scope.context, settings.priority, "topics-v4"]),
    signal,
  );
  const plan: Plan = {
    scope,
    rows,
    current,
    settings,
    topics: [],
    assignments: {},
    destinations: {},
  };
  const pools = settings.pooled
    ? [items]
    : [...new Set(items.map((t) => t.win))].map((w) =>
        items.filter((t) => t.win === w),
      );
  for (const pool of pools) {
    const result = await classify(references(pool, settings), cached, saved);
    const indices = result.topics.map((t) => {
      const found = plan.topics.findIndex((x) => x.name === t.name);
      return found < 0 ? plan.topics.push(t) - 1 : found;
    });
    for (const [index, t] of pool.entries())
      plan.assignments[t.id] =
        indices[result.assignments[index + 1] ?? -1] ?? -1;
  }
  plan.destinations = destinations(plan);
  await clear();
  return plan;
}

export async function findMatches(
  items: ReturnType<typeof inputs>,
  settings: Settings,
  prompt: string,
  signal: AbortSignal,
  status: Status,
) {
  const { model } = await connect(signal, status, prompt, true);
  const refs = references(items, settings);
  const ids: number[] = [];
  for (let i = 0; i < refs.length; i += 32) {
    const answers = await model.choose(refs.slice(i, i + 32), () => [
      { value: "yes", description: "Matches the filter" },
      { value: "no", description: "Unrelated or uncertain" },
    ]);
    answers.forEach((a, j) => {
      const t = items[i + j];
      if (t && a === "yes") ids.push(t.id);
    });
  }
  return ids;
}
export async function revise(
  plan: Plan,
  prompt: string,
  signal: AbortSignal,
  status: Status,
) {
  const { client } = await connect(signal, status, prompt);
  const { patch } = await import("./model");
  const pool = inputs(
    plan.rows,
    plan.current,
    plan.settings,
    plan.scope,
  ).filter((t) => plan.rows.some((r) => r.id === t.id && eligible(r, plan)));
  if (!pool.length) throw Error("No editable tabs.");
  const items = references(pool, plan.settings).map((t, i) => ({
    ...t,
    category: plan.assignments[pool[i]?.id ?? -1] ?? -1,
  }));
  const changes = await patch(
    client,
    signal,
    items,
    plan.topics,
    prompt,
    plan.settings.priority,
  );
  const topics = plan.topics.map((t) => ({ ...t }));
  const assignments = { ...plan.assignments };
  const used = new Set<number>();
  for (const edit of changes) {
    let index = edit.index;
    if (index === -2) index = topics.length;
    if (index >= 0) {
      if (!edit.name.trim() || index > topics.length || index >= 254)
        throw Error("Invalid category edit.");
      topics[index] = { name: edit.name, description: edit.description };
    }
    for (const id of edit.ids) {
      const t = pool[id - 1];
      if (!t || used.has(id)) throw Error("Invalid or duplicated tab edit.");
      used.add(id);
      assignments[t.id] = index;
    }
  }
  const next = { ...plan, topics, assignments };
  next.destinations = { ...destinations(next), ...plan.destinations };
  return next;
}
