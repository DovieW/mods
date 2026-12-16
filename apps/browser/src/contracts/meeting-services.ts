// Only selectable live Meetings models. Each entry owns its endpoint and key.
export const speechModels = {
  "whisper-large-v3-turbo": {
    provider: "Groq",
    label: "Whisper Large v3 Turbo",
    direct: true,
    mode: "chunks",
  },
  "whisper-large-v3": {
    provider: "Groq",
    label: "Whisper Large v3",
    direct: true,
    mode: "chunks",
  },
  "mods:whisper-large-v3-turbo": {
    provider: "Groq",
    label: "Whisper Large v3 Turbo · Desktop Mods",
    mode: "chunks",
    direct: false,
  },
  "mods:whisper-large-v3": {
    provider: "Groq",
    label: "Whisper Large v3 · Desktop Mods",
    mode: "chunks",
    direct: false,
  },
  "assemblyai-stt-3-7-realtime": {
    provider: "AssemblyAI",
    label: "STT 3.7 Realtime",
    direct: false,
    mode: "realtime",
  },
  "nova-3": {
    provider: "Deepgram",
    label: "Nova-3",
    direct: false,
    mode: "realtime",
  },
  scribe_v3_live: {
    provider: "ElevenLabs",
    label: "Scribe v3 Live",
    direct: false,
    mode: "realtime",
  },
  "browser:nova-3": {
    provider: "Deepgram",
    label: "Nova-3",
    direct: true,
    mode: "realtime",
  },
  "browser:assemblyai-stt-3-7-realtime": {
    provider: "AssemblyAI",
    label: "STT 3.7 Realtime",
    direct: true,
    mode: "realtime",
  },
  "browser:scribe_v3_live": {
    provider: "ElevenLabs",
    label: "Scribe v3 Live",
    direct: true,
    mode: "realtime",
  },
  "mods:nova-3": {
    provider: "Deepgram",
    label: "Nova-3 · Desktop Mods",
    direct: false,
    mode: "realtime",
  },
  "mods:assemblyai-stt-3-7-realtime": {
    provider: "AssemblyAI",
    label: "STT 3.7 Realtime · Desktop Mods",
    direct: false,
    mode: "realtime",
  },
  "mods:scribe_v3_live": {
    provider: "ElevenLabs",
    label: "Scribe v3 Live · Desktop Mods",
    direct: false,
    mode: "realtime",
  },
  "mods:gpt-transcribe": {
    provider: "OpenAI",
    label: "GPT Transcribe · Desktop Mods",
    direct: false,
    mode: "chunks",
  },
} as const;
export type SpeechModel = keyof typeof speechModels;
export function isSpeechModel(value: unknown): value is SpeechModel {
  return typeof value === "string" && Object.hasOwn(speechModels, value);
}
export const groqOrigin = "https://api.groq.com/*";

export function speechOrigin(model: SpeechModel) {
  switch (speechModels[model].provider) {
    case "AssemblyAI":
      return "https://streaming.assemblyai.com/*";
    case "Deepgram":
      return "https://api.deepgram.com/*";
    case "ElevenLabs":
      return "https://api.elevenlabs.io/*";
    case "OpenAI":
      return "https://api.openai.com/*";
    case "Groq":
      return groqOrigin;
  }
}
