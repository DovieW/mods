import { z } from "zod";
import { address, observe, title, type Entry } from "./library";
import { siteOf } from "./providers";
import { viewSchema } from "./views";

const clock = z.number().int().nonnegative();
export const savedSchema = z.object({
  id: z.uuid(),
  name: z.string().max(80),
  view: viewSchema,
  changed: clock,
  deleted: z.boolean(),
});
export type Saved = z.infer<typeof savedSchema>;
const entrySchema = z.strictObject({
  url: z.string().max(512),
  title: z.string().trim().min(1).max(250),
  project: z.string().max(210),
  pin: z.boolean(),
  rank: clock,
  folder: z.string().max(60),
  custom: z.string().max(250),
  note: z.string().max(1000),
  archived: z.boolean(),
});
export const packetSchema = z.strictObject({
  at: clock,
  entry: entrySchema.nullable(),
});
type Packet = z.infer<typeof packetSchema>;
export function curated(e: Entry) {
  return !e.hidden && !!(e.pin || e.folder || e.custom || e.note || e.archived);
}
// User preference: keep anything intentionally organized, even if the destination
// device has never seen that link. Sync just enough to reopen and search it.
// Passive observations, previous titles, account hints, tab state and visits
// stay local. Do not serialize the whole Entry when adding fields here.
export function packet(e: Entry): Packet {
  const at = e.edited || 1;
  if (!curated(e)) return { at, entry: null };
  return {
    at,
    entry: {
      url: e.url.replace(
        /^https:\/\/gemini\.google\.com\/u\/\d+\//,
        "https://gemini.google.com/",
      ),
      title: e.title,
      project: e.project,
      pin: e.pin,
      rank: e.rank ?? e.first,
      folder: e.folder,
      custom: e.custom ?? "",
      note: e.note ?? "",
      archived: e.archived ?? false,
    },
  };
}
export function validProject(id: string, project: unknown) {
  return typeof project === "string" &&
    /^p:(?:(?:claude|grok):)?[\w-]{1,180}$/.test(project) &&
    siteOf(project) === siteOf(id)
    ? project
    : "";
}
export function integrate(
  old: Entry | undefined,
  remote: Packet,
  now: number,
): Entry | undefined {
  if (old?.hidden || (old?.edited ?? 0) >= remote.at) return;
  const e = remote.entry;
  if (!e)
    return old
      ? {
          ...old,
          pin: false,
          rank: 0,
          folder: "",
          custom: "",
          note: "",
          archived: false,
          edited: remote.at,
        }
      : undefined;
  const link = address(e.url);
  if (
    !link ||
    link.url !== e.url ||
    !title(e.title) ||
    (old && old.id !== link.id)
  )
    return;
  const base =
    old ??
    observe(
      { ...link, project: link.project || validProject(link.id, e.project) },
      title(e.title),
      now,
      false,
    );
  return {
    ...base,
    pin: e.pin,
    rank: e.rank,
    folder: e.folder,
    custom: e.custom,
    note: e.note,
    archived: e.archived,
    edited: remote.at,
  };
}
export type Edit = Partial<
  Pick<
    Entry,
    "pin" | "folder" | "note" | "custom" | "hidden" | "archived" | "rank"
  >
>;
export function editEntry(
  old: Entry | undefined,
  patch: Edit,
  time: number,
): Entry | undefined {
  if (!old || old.hidden) return;
  const edited = Math.max(time, (old.edited ?? 0) + 1);
  if (patch.hidden) {
    const blank = observe({ id: old.id, url: "", project: "" }, "", 0, false);
    return {
      ...blank,
      hidden: true,
      edited: curated(old) || old.edited ? edited : 0,
    };
  }
  return {
    ...old,
    ...patch,
    edited,
    ...(patch.pin && !old.pin ? { rank: patch.rank ?? time } : {}),
  };
}
