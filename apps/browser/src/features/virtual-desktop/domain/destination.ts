import * as z from "zod/mini";

const nativeWindow = z.object({
  title: z.number().check(z.int(), z.minimum(0), z.maximum(0xffffffff)),
  left: z.number().check(z.int()),
  top: z.number().check(z.int()),
  width: z.number().check(z.int(), z.minimum(1)),
  height: z.number().check(z.int(), z.minimum(1)),
  source: z.boolean(),
  destination: z.boolean(),
});
export const neighborSnapshot = z.object({
  ok: z.literal(true),
  salt: z.string().check(z.regex(/^[a-zA-Z0-9]{1,80}$/)),
  windows: z.array(nativeWindow).check(z.maxLength(64)),
});
type NativeWindow = z.infer<typeof nativeWindow>;
type Snapshot = z.infer<typeof neighborSnapshot>;
type ChromeWindow = {
  focused?: boolean;
  id: number;
  title: string;
  width?: number | undefined;
  height?: number | undefined;
  left?: number | undefined;
  top?: number | undefined;
};

function titleHash(salt: string, title: string) {
  let hash = 2166136261;
  const key = salt + title.trim();
  for (let index = 0; index < key.length; index++)
    hash = Math.imul(hash ^ key.charCodeAt(index), 16777619);
  return hash >>> 0;
}

function closeBounds(native: NativeWindow, candidate: ChromeWindow) {
  return (["left", "top", "width", "height"] as const).every(
    (key) =>
      candidate[key] !== undefined &&
      Math.abs(native[key] - candidate[key]) <= 20,
  );
}

export function destinationId(
  snapshot: Snapshot,
  windows: ChromeWindow[],
  sourceId: number,
) {
  const [source, ...extra] = snapshot.windows.filter((entry) => entry.source);
  const sourceChrome = windows.find((entry) => entry.id === sourceId);
  if (
    !source ||
    extra.length ||
    !sourceChrome ||
    (source.title !== titleHash(snapshot.salt, sourceChrome.title) &&
      !(sourceChrome.focused && closeBounds(source, sourceChrome)))
  )
    return { error: "desktop_source" } as const;
  const seen = new Set<number>();
  for (const native of snapshot.windows) {
    if (!native.destination || native.source) continue;
    const matches = windows.filter(
      (candidate) =>
        candidate.id !== sourceId &&
        titleHash(snapshot.salt, candidate.title) === native.title,
    );
    const nativeMatches = snapshot.windows.filter(
      (candidate) => candidate.title === native.title,
    );
    if (matches.length === 1 && nativeMatches.length === 1 && matches[0]) {
      seen.add(matches[0].id);
      continue;
    }
    for (const candidate of matches) {
      if (
        closeBounds(native, candidate) &&
        matches.filter((entry) => closeBounds(native, entry)).length === 1 &&
        nativeMatches.filter((entry) => closeBounds(entry, candidate))
          .length === 1
      )
        seen.add(candidate.id);
    }
  }
  const [id, ...other] = seen;
  if (id === undefined) return { error: "desktop_destination" } as const;
  if (other.length) return { error: "desktop_ambiguous" } as const;
  return { id };
}
