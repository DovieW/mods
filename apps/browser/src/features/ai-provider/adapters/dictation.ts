import { readAiProviderProfile } from "./settings";
import { providerCredential } from "./credential";
import { providerFailure } from "./failure";
import { validModelId } from "../domain/settings";
import { chunkModel } from "../../../contracts/meeting";

const preference = "mods.assistant.dictation.model";
export async function dictationModel() {
  const value: unknown = (await chrome.storage.local.get(preference))[
    preference
  ];
  return validModelId(value) ? value : chunkModel;
}

export async function saveDictationModel(value: string) {
  const model = value.trim() || chunkModel;
  if (!validModelId(model))
    throw Error("Enter a valid transcription model ID.");
  await chrome.storage.local.set({ [preference]: model });
  return model;
}

export async function prepareDictation(signal: AbortSignal) {
  const [profile, model] = await Promise.all([
    readAiProviderProfile(),
    dictationModel(),
  ]);
  const key = await providerCredential(profile, signal);
  return async (audio: Blob, format = "webm") => {
    const body = new FormData();
    body.set("model", model);
    body.set("file", audio, "recording." + format);
    const response = await fetch(
      profile.settings.base + "/audio/transcriptions",
      {
        method: "POST",
        body,
        headers: key ? { Authorization: "Bearer " + key } : {},
        signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      },
    );
    if (!response.ok) throw providerFailure(response.status);
    const result: unknown = await response.json();
    if (
      !result ||
      typeof result !== "object" ||
      !("text" in result) ||
      typeof result.text !== "string" ||
      !result.text.trim()
    )
      throw Error("No speech was transcribed. Try dictating again.");
    return result.text.trim();
  };
}
