import { z } from "zod";

export type ToolResult =
  { ok: true; data: unknown; imageUrl?: string } | { ok: false; error: string };
export function toolText(result: ToolResult) {
  return JSON.stringify(result.ok ? { ok: true, data: result.data } : result);
}
export type PreparedChange = {
  preview: string;
  requiresConfirmation?: boolean;
  version?: string;
  check: () => Promise<void>;
  apply: () => Promise<unknown>;
};
type ToolContext = { signal: AbortSignal };
type Tool = {
  name: string;
  group: string;
  description: string;
  access: "read" | "routine" | "review";
  schema: z.ZodType;
  run: (
    raw: unknown,
    context: ToolContext,
  ) => Promise<ToolResult | PreparedChange>;
};

export const succeed = (data: unknown): ToolResult => ({ ok: true, data });
export const fail = (error: string): ToolResult => ({ ok: false, error });

export function createTools(authorize?: (name: string) => Promise<boolean>) {
  const entries = new Map<string, Tool>();
  return {
    add<Schema extends z.ZodType>(config: {
      name: string;
      group: string;
      description: string;
      access: Tool["access"];
      schema: Schema;
      run: (
        args: z.output<Schema>,
        context: ToolContext,
      ) => Promise<ToolResult | PreparedChange>;
    }) {
      if (entries.has(config.name)) throw Error("Duplicate assistant tool.");
      entries.set(config.name, {
        ...config,
        async run(raw, context) {
          context.signal.throwIfAborted();
          const args = config.schema.safeParse(raw);
          if (!args.success) return fail("Invalid arguments.");
          if (authorize && !(await authorize(config.name)))
            return fail("This tool is disabled or access changed.");
          context.signal.throwIfAborted();
          const result = await config.run(args.data, context);
          if (!authorize || !("apply" in result)) return result;
          return {
            ...result,
            async apply() {
              if (!(await authorize(config.name)))
                throw Error("This tool is disabled or access changed.");
              context.signal.throwIfAborted();
              return result.apply();
            },
          };
        },
      });
    },
    entries: () => Array.from(entries.values()),
    get: (name: string) => entries.get(name),
  };
}

export const programReadable = (entry: Pick<Tool, "name" | "access">) =>
  entry.access === "read" &&
  entry.name !== "page_screenshot" &&
  !entry.name.startsWith("meeting_");
export type Tools = ReturnType<typeof createTools>;

export const reference = z.string().min(1).max(64);
export const noArguments = z.strictObject({});
