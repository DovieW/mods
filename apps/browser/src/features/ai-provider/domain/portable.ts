import { z } from "zod";
import {
  portableFavorites,
  portableModels,
} from "../../../contracts/shared-models";

export const deviceId = z
  .string()
  .regex(
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
const scopes = z.enum(["models", "favorites", "appearance"]);
const modelMap = z
  .record(z.string().min(1).max(24), z.string().min(1).max(80))
  .refine((models) =>
    Object.entries(models).every(([task, alias]) =>
      portableModels.some(
        (item) =>
          item.alias === alias && item.tasks.some((role) => role === task),
      ),
    ),
  );
const preferences = z
  .strictObject({
    appearance: z.enum(["system", "light", "dark"]).optional(),
    favorites: z
      .array(z.enum(portableFavorites))
      .max(100)
      .refine((items) => new Set(items).size === items.length)
      .optional(),
    models: modelMap.optional(),
  })
  .refine((value) => Object.keys(value).length > 0);
export const preferenceRecord = z.strictObject({
  created_at: z.number().int(),
  settings: preferences,
});
export type PreferenceRecord = z.infer<typeof preferenceRecord>;

export const deviceStatus = z.strictObject({
  ok: z.literal(true),
  device_id: deviceId,
  scopes: z.array(scopes).max(3),
});
export const envelope = z.strictObject({
  id: deviceId,
  version: z.literal(1),
  expires_at: z.number().int(),
  ciphertext: z
    .string()
    .min(23)
    .max(87382)
    .regex(/^[A-Za-z0-9_-]+$/),
});
export const encryptedSettings = z.strictObject({
  ok: z.literal(true),
  device_id: deviceId,
  public_key: z
    .string()
    .length(87)
    .regex(/^[A-Za-z0-9_-]+$/),
  envelope,
});

export const acceptedRecord = z.strictObject({
  device: deviceId,
  record: preferenceRecord,
});

export function checkDate(
  record: PreferenceRecord,
  expires: number,
  now: number,
  previous: number,
) {
  if (
    expires <= now ||
    expires > now + 86400 ||
    record.created_at < expires - 86400 ||
    record.created_at > Math.min(expires, now + 120) ||
    record.created_at <= previous
  )
    throw Error("Expired or previously applied preferences.");
}

export function localSuggestions(record: PreferenceRecord) {
  const items = new Map<string, string>();
  for (const favorite of record.settings.favorites ?? []) {
    if (favorite === "screenshot-tools") items.set(favorite, "Screenshots");
    if (favorite === "clipboard") items.set("copy-url", "Copy URL");
    if (favorite === "audio") items.set("media-controls", "Media controls");
  }
  return [...items].map(([id, label]) => ({ id, label }));
}

export function availableModels(record: PreferenceRecord) {
  return Object.entries(record.settings.models ?? {}).flatMap(
    ([task, alias]) => {
      const model = portableModels.find((entry) => entry.alias === alias);
      return model
        ? [{ task, model: model.model, provider: model.provider }]
        : [];
    },
  );
}
