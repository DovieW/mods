import * as z from "zod/mini";

export const nativeThemeKey = "mods.nativeDark.v1";
const controlLabel = z.string().check(z.minLength(1), z.maxLength(80));
export const darkControl = z.union([
  z.object({
    kind: z.literal(["select", "button"]),
    label: controlLabel,
    option: z.optional(z.string().check(z.minLength(1), z.maxLength(32))),
  }),
  z.object({
    kind: z.literal("appearance"),
    label: controlLabel,
    path: z.array(controlLabel).check(z.maxLength(2)),
  }),
]);
export type DarkControl = z.infer<typeof darkControl>;

const darkRule = z.object({
  origin: z.string().check(z.maxLength(512)),
  control: darkControl,
  enabled: z.boolean(),
});
export type DarkRule = z.infer<typeof darkRule>;
export const maxNativeDarkRules = 128;

export function nativeThemeOrigin(value: string) {
  const url = URL.parse(value);
  if (
    url &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    !url.username &&
    !url.password
  )
    return url.origin;
}

export function nativeThemeGrant(origin: string) {
  const url = new URL(origin);
  return { origins: [`${url.protocol}//${url.hostname}/*`] };
}

export function readDarkRules(value: unknown) {
  const byOrigin = new Map<string, DarkRule>();
  if (Array.isArray(value)) {
    for (const item of value.slice(0, maxNativeDarkRules) as unknown[]) {
      const parsed = darkRule.safeParse(item);
      if (
        parsed.success &&
        nativeThemeOrigin(parsed.data.origin) === parsed.data.origin
      )
        byOrigin.set(parsed.data.origin, parsed.data);
    }
  }
  return [...byOrigin.values()];
}
