import {
  efforts,
  tiers,
  type AiProviderProfile,
} from "../../ai-provider/public";
import { z } from "zod";
import { scopeSnapshot } from "./scope";
import { pageSnapshot } from "./page-tools";

const targetsSnapshot = z.object({
  scope: scopeSnapshot,
  pages: pageSnapshot,
});
const pendingReview = z.object({
  fingerprint: z.string().max(3000),
  hostedTools: z.boolean().optional(),
  model: z.string().min(1).max(180).optional(),
  effort: z.enum(efforts).optional(),
  tier: z.enum(tiers).optional(),
  windowId: z.number().int(),
  mode: z.enum(["tab", "all"]),
  expires: z.number(),
  state: z.string().max(1_000_000),
  targets: targetsSnapshot,
  proposals: z
    .array(z.tuple([z.string(), z.string(), z.string().nullable()]))
    .max(120),
  attempted: z.array(z.string()).max(120),
  seen: z.array(z.string()).max(200),
  calls: z.number(),
  programCalls: z.number(),
  bytes: z.number(),
});

export type Checkpoint = z.infer<typeof pendingReview>;
// A catalog edit alone does not invalidate a paused turn. Its chosen model
// is validated separately when the turn resumes.
export function checkpointFingerprint(
  profile: AiProviderProfile,
  legacy = false,
) {
  const settings = Object.fromEntries(
    Object.entries(profile.settings).filter(
      ([key]) => key !== "models" && (key !== "model" || legacy),
    ),
  );
  return JSON.stringify({ ...profile, settings });
}
const key = (id: string) => "mods.assistant.review." + id;

export async function readCheckpoint(id: string) {
  const raw: unknown = (await chrome.storage.session.get(key(id)))[key(id)];
  const parsed = pendingReview.safeParse(raw);
  if (parsed.success && parsed.data.expires > Date.now()) return parsed.data;
  if (raw !== undefined) await clearCheckpoint(id);
}

export async function saveCheckpoint(id: string, value: Checkpoint) {
  if (!pendingReview.safeParse(value).success) return;
  try {
    await chrome.storage.session.set({ [key(id)]: value });
  } catch {
    // A full session store must not prevent review in the open panel.
  }
}

export function clearCheckpoint(id: string) {
  return chrome.storage.session.remove(key(id));
}
