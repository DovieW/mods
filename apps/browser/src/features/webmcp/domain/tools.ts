import * as z from "zod/mini";

export const toolMetadata = z
  .array(
    z.object({
      name: z.string().check(z.minLength(1), z.maxLength(200)),
      description: z.string().check(z.maxLength(1000)),
      inputs: z.string().check(z.maxLength(6000)),
      origin: z.string().check(z.maxLength(300)),
    }),
  )
  .check(z.maxLength(32));
export type ToolMetadata = z.infer<typeof toolMetadata>;
export const webmcpBridge = "browser-mods-webmcp-metadata";
export const webmcpPanel = "webmcp-panel.html";
