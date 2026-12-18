import {
  CHATGPT_ORIGIN,
  conversationId,
} from "../../../contracts/chatgpt-screenshot";
import { provider, external, siteOf, sites } from "./providers";
import { oneEdit, words } from "../../../core/title-terms";

export function address(input: string) {
  const u = URL.parse(input, CHATGPT_ORIGIN);
  if (!u || u.username || u.password) return;
  const site = provider(u.origin);
  if (!site) return;
  if (site !== "chatgpt") return external(site, u);
  const chat = conversationId(u.href);
  const slug = /^\/g\/(g-p-[\w-]{1,160})\/(?:project|c\/[\w-]+)\/?$/.exec(
    u.pathname,
  )?.[1];
  // The readable suffix of a ChatGPT project URL can change on rename.
  const project = slug?.match(/^g-p-[a-f0-9]{32}(?=-|$)/i)?.[0] ?? slug;
  if (!chat && !project) return;
  return {
    id: chat ? "c:" + chat : "p:" + String(project),
    url: u.origin + u.pathname.replace(/\/$/, ""),
    project: project ? "p:" + project : "",
  };
}
export type Link = NonNullable<ReturnType<typeof address>>;
export type Entry = Link & {
  title: string;
  aliases: string[];
  first: number;
  seen: number;
  opened: number;
  visits: number;
  pin: boolean;
  folder: string;
  hidden: boolean;
  account?: string;
  created?: number;
  updated?: number;
  closed?: number;
  rank?: number;
  custom?: string;
  note?: string;
  archived?: boolean;
  edited?: number;
};
export function title(value: unknown) {
  return typeof value === "string"
    ? value.replace(/^◌\s*/, "").replace(/\s+/g, " ").trim().slice(0, 250)
    : "";
}
export function observe(
  link: Link,
  name: string,
  time: number,
  visit: boolean,
  old?: Entry,
): Entry {
  const newer = !old || time >= old.seen;
  const current = newer ? name : old.title;
  const alias = newer ? old?.title : name;
  const aliases = [
    ...new Set(
      [alias, ...(old?.aliases ?? [])].filter(
        (v): v is string => !!v && v !== current,
      ),
    ),
  ].slice(0, 12);
  const keep = old && (!newer || (!link.project && old.project));
  return {
    ...old,
    ...link,
    ...(keep ? { url: old.url, project: old.project } : {}),
    title: current,
    aliases,
    first: Math.min(old?.first ?? time, time),
    seen: Math.max(old?.seen ?? 0, time),
    opened: Math.max(old?.opened ?? 0, visit ? time : 0),
    visits: (old?.visits ?? 0) + Number(visit),
    pin: old?.pin ?? false,
    folder: old?.folder ?? "",
    hidden: old?.hidden ?? false,
  };
}
const concepts = [
  "travel vacation holiday flights trip hotel",
  "tax taxes irs deductions returns",
  "finance money budget banking financial",
  "work career employment job hiring",
  "bug bugs fix repair debugging error troubleshooting",
  "code programming development software coding",
  "health medical doctor healthcare",
  "email mail gmail inbox",
  "image photo picture screenshot",
  "car auto vehicle",
  "home house housing",
  "ai llm chatgpt openai",
  "security privacy authentication login password",
  "school education study learning",
  "recipe cooking food dinner",
  "meeting calendar appointment scheduling",
  "notes writing draft document",
  "performance slow speed optimize",
].map(words);
const fold = (value: string) =>
  value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
export function index(entries: Entry[]) {
  const projects = new Map(
    entries.filter((e) => e.id.startsWith("p:")).map((e) => [e.id, e]),
  );
  return entries.map((item) => {
    const project = projects.get(item.project);
    const name = fold(item.custom || item.title);
    const field = fold(
      [
        item.title,
        item.custom,
        item.note,
        sites[siteOf(item.id)].label,
        project?.custom,
        ...item.aliases,
        item.folder,
        project?.title,
        ...(project?.aliases ?? []),
      ].join("\n"),
    );
    return { item, name, field, tokens: words(field), project };
  });
}
// Expand only strong associations from several different titles. Keep these
// below literal and typo matches and never expand a quoted phrase.
function relatedTerms(rows: ReturnType<typeof index>, term: string) {
  const result = new Set(concepts.find((group) => group.includes(term)));
  if (term.length < 3 || rows.length < 5) return result;
  const counts = new Map<string, number>();
  let hits = 0;
  for (const { tokens, name } of rows) {
    if (!tokens.includes(term)) continue;
    const terms = new Set(words(name));
    if (!terms.has(term)) continue;
    hits++;
    for (const word of terms) {
      if (
        word === term ||
        word.length < 4 ||
        /\d/.test(word) ||
        [
          "from",
          "with",
          "that",
          "this",
          "what",
          "your",
          "about",
          "into",
          "have",
          "when",
          "will",
          "does",
          "using",
          "should",
          "where",
          "which",
          "there",
          "some",
          "more",
          "than",
          "they",
          "their",
        ].includes(word)
      )
        continue;
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  for (const [word, count] of [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)) {
    if (count >= 3 && count >= hits * 0.6) result.add(word);
  }
  return result;
}
export function search(
  rows: ReturnType<typeof index>,
  query: string,
  related = false,
) {
  const q = fold(query.trim()).slice(0, 300);
  const terms = Array.from(q.matchAll(/"([^"]+)"|([^\s"]+)/g), (m) => {
    const term = m[1] ?? m[0];
    return {
      term,
      phrase: !!m[1],
      alternatives: related && !m[1] ? relatedTerms(rows, term) : undefined,
    };
  });
  const matches = [];
  for (const row of rows) {
    const { name, field, tokens } = row;
    let score = q && name === q ? 100 : q && name.startsWith(q) ? 40 : 0;
    let match = true;
    for (const { term, phrase, alternatives } of terms) {
      if (name.includes(term)) score += tokens.includes(term) ? 12 : 8;
      else if (field.includes(term)) score += 5;
      else if (
        !phrase &&
        term.length >= 4 &&
        !/\d/.test(term) &&
        tokens.some((t) => oneEdit(term, t))
      )
        score += 2;
      else if (alternatives && tokens.some((t) => alternatives.has(t))) score++;
      else {
        match = false;
        break;
      }
    }
    if (match) matches.push({ row, score });
  }
  return matches
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.row.item.pin) - Number(a.row.item.pin) ||
        b.row.item.opened - a.row.item.opened ||
        b.row.item.visits - a.row.item.visits ||
        b.row.item.seen - a.row.item.seen ||
        a.row.name.localeCompare(b.row.name),
    )
    .map((m) => m.row);
}
