import * as z from "zod/mini";

export const captureId = z.uuid();
const cropBox = z.object({
  x: z.number().check(z.int(), z.nonnegative()),
  y: z.number().check(z.int(), z.nonnegative()),
  width: z.number().check(z.int(), z.positive()),
  height: z.number().check(z.int(), z.positive()),
});
const point = z.object({
  x: z.number().check(z.int(), z.nonnegative()),
  y: z.number().check(z.int(), z.nonnegative()),
});
const mark = z.object({
  tool: z.enum(["pen", "highlight", "arrow", "rectangle", "redact", "text"]),
  color: z.string().check(z.regex(/^#[0-9a-f]{6}$/i)),
  size: z.number().check(z.int(), z.gte(1), z.lte(32)),
  text: z.string().check(z.maxLength(200)),
  points: z.array(point).check(z.minLength(2), z.maxLength(4096)),
});
export type Mark = z.infer<typeof mark>;
export const fullPageRequest = z.object({
  type: z.literal("mods.full-page"),
  id: captureId,
  action: z.enum([
    "cancel",
    "retry",
    "editor",
    "screenshot-pdf",
    "print-pdf",
    "print-dialog",
    "copy-path",
    "prepare-crop",
    "copy-smaller",
    "copy-crop",
    "save-crop",
  ]),
  crop: z.optional(cropBox),
  marks: z.optional(z.array(mark).check(z.maxLength(128))),
});
