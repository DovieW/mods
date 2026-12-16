import {
  speechModels,
  type SpeechModel,
} from "../../../contracts/meeting-services";
import { aiDataTransaction } from "../../../platform/storage/ai-data";

function slot(profile: string, model: SpeechModel) {
  return JSON.stringify(["meeting", profile, speechModels[model].provider]);
}
export async function readSpeechKey(profile: string, model: SpeechModel) {
  const value: unknown = await aiDataTransaction("keys", "readonly", (table) =>
    table.get(slot(profile, model)),
  );
  return typeof value === "string" ? value : "";
}
export async function saveSpeechKey(
  profile: string,
  model: SpeechModel,
  key?: string,
) {
  if (key !== undefined && (!key || key.length > 1024 || /\s/.test(key)))
    throw Error("Enter a valid API key.");
  const id = slot(profile, model);
  if (key === undefined)
    await aiDataTransaction("keys", "readwrite", (table) => table.delete(id));
  else
    await aiDataTransaction("keys", "readwrite", (table) => table.put(key, id));
}
