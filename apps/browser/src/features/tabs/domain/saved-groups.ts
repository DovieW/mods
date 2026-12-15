import * as z from "zod/mini";

export const maxSavedGroups = 30;
export const maxSavedGroupTabs = 50;

const groupColor = z.literal([
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
]);
const groupUrl = z.string().check(
  z.maxLength(2048),
  z.refine((value) => {
    const url = URL.parse(value);
    return (
      url !== null &&
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
    );
  }),
);
export const savedGroupSchema = z.object({
  id: z.uuid(),
  title: z.string().check(z.maxLength(160)),
  color: groupColor,
  urls: z.array(groupUrl).check(z.minLength(1), z.maxLength(maxSavedGroupTabs)),
});
export type SavedGroup = z.infer<typeof savedGroupSchema>;

export function readSavedGroups(value: unknown) {
  const entries: unknown[] = Array.isArray(value) ? value : [];
  const groups = new Map<string, SavedGroup>();
  for (const entry of entries.slice(0, maxSavedGroups)) {
    const parsed = savedGroupSchema.safeParse(entry);
    if (parsed.success) groups.set(parsed.data.id, parsed.data);
  }
  return [...groups.values()];
}

export function sameGroup(left: SavedGroup, right: SavedGroup) {
  return (
    left.title === right.title &&
    left.color === right.color &&
    left.urls.length === right.urls.length &&
    left.urls.every((url, index) => url === right.urls[index])
  );
}
