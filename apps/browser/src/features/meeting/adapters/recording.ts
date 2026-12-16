import {
  prepareDictation,
  readAiProviderProfile,
} from "../../ai-provider/public-settings";
import { groqOrigin } from "../../../contracts/meeting-services";
import type { VoiceNoteFormat } from "../../../contracts/voice-notes";
import { verifyRoute, desktopBatch } from "./desktop";
import type { Policy } from "./policy";
import { readSpeechKey } from "./credentials";

export async function prepareRecording(
  profile: string,
  policy: Policy,
  signal: AbortSignal,
) {
  if ((await readAiProviderProfile()).id !== profile)
    throw Error("Transcription profile changed.");
  if (policy.route) {
    const route = await verifyRoute(policy.route);
    return (data: Blob, format: VoiceNoteFormat) =>
      desktopBatch(route, data, format, signal);
  }
  const model = policy.browserModel;
  if (!model || model === "openai") return prepareDictation(signal);
  if (model !== "whisper-large-v3" && model !== "whisper-large-v3-turbo")
    throw Error("Review your saved model.");
  const key = await readSpeechKey(profile, model);
  if (!key || !(await chrome.permissions.contains({ origins: [groqOrigin] })))
    throw Error("Save a Groq key and allow access in Meetings.");
  return async (data: Blob, format: VoiceNoteFormat) => {
    const form = new FormData();
    form.set("model", model);
    form.set("file", data, "recording." + format);
    const response = await fetch(
      "https://api.groq.com/openai/v1/audio/transcriptions",
      {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
        headers: { Authorization: "Bearer " + key },
        body: form,
      },
    );
    if (!response.ok) throw Error("Groq could not transcribe this recording.");
    const result = (await response.json()) as { text?: unknown };
    if (typeof result.text !== "string" || !result.text.trim())
      throw Error("No speech was transcribed.");
    return result.text.trim();
  };
}
