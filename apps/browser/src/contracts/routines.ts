import * as z from "zod/mini";
export const routineMessage = z.strictObject({
  target: z.literal("background"),
  type: z.literal("routine"),
  action: z.literal(["run", "groups", "cancel", "status"]),
  id: z.string().check(z.regex(/^[a-z][a-z0-9-]{0,62}$/)),
  inputs: z.record(
    z.string(),
    z.union([z.string().check(z.maxLength(63)), z.boolean(), z.int()]),
  ),
});
export type RoutineMessage = z.infer<typeof routineMessage>;
