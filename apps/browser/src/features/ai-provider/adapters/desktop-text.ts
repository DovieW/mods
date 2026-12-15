import { z } from "zod";
import { aiPermission, aiRequest } from "../../../platform/chrome/ai-helper";

// Device-specific grants are deliberately outside profile exports and Chrome Sync.
export const desktopTextPrefix = "mods.device.explanations.";
const endpoint = z.strictObject({
  selection: z.string().max(120).optional(),
  options: z
    .strictObject({
      reasoning: z.string().optional(),
      serviceTier: z.string().optional(),
    })
    .optional(),
  provider: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-zA-Z0-9_-]+$/),
  model: z
    .string()
    .min(1)
    .max(180)
    .regex(/^[^\r\n\t]+$/),
});
const reply = z.strictObject({
  ok: z.literal(true),
  text: z.string().trim().min(1).max(500000),
});
export type TextChoice = z.infer<typeof endpoint>;
export const providerStatus = endpoint.extend({
  ok: z.literal(true),
  allowed: z.boolean(),
  configured: z.boolean(),
  choices: z
    .array(
      endpoint.extend({
        name: z.string(),
        selection: z.string(),
        reasoning: z.array(z.string()),
        tiers: z.array(z.string()),
      }),
    )
    .optional(),
});

export async function readTextChoice(
  profile: string,
): Promise<TextChoice | undefined> {
  const slot = desktopTextPrefix + profile;
  const value: unknown = (await chrome.storage.local.get(slot))[slot];
  if (value === undefined) return;
  const result = endpoint.safeParse(value);
  if (!result.success)
    throw Error("Reset Page Scripts access in Desktop Mods settings.");
  return result.data;
}

export async function saveTextChoice(profile: string, choice?: TextChoice) {
  const slot = desktopTextPrefix + profile;
  if (choice === undefined) return chrome.storage.local.remove(slot);
  if (!(await chrome.permissions.contains(aiPermission)))
    throw Error("Desktop access is unavailable.");
  await chrome.storage.local.set({ [slot]: endpoint.parse(choice) });
}

export async function desktopText(
  profile: string,
  expected: TextChoice,
  instructions: string,
  input: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const current = await readTextChoice(profile);
  if (
    current?.provider !== expected.provider ||
    current.model !== expected.model ||
    current.selection !== expected.selection ||
    !(await chrome.permissions.contains(aiPermission)) ||
    chrome.extension.inIncognitoContext
  )
    throw Error("Check this profile’s Desktop Mods access.");
  signal.throwIfAborted();
  const result = await aiRequest({
    protocol: 1,
    action: "mods-provider-text",
    text: input,
    instructions,
    provider: current.provider,
    model: current.model,
    ...(current.selection
      ? { selection: current.selection, options: current.options ?? {} }
      : {}),
  }).catch(() => undefined);
  signal.throwIfAborted();
  const checked = reply.safeParse(result);
  if (!checked.success)
    throw Error("Check the approved provider and model in Desktop Mods.");
  return checked.data.text.slice(0, 12000);
}
