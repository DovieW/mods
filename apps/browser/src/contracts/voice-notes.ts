export const voiceNoteProtocol = 1;
export const voiceNoteMaxBytes = 20 * 1024 * 1024;
export const voiceNoteFrameBytes = 192 * 1024;

export const voiceNoteFormats = {
  ogg: "audio/ogg",
  webm: "audio/webm",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
} as const;
export type VoiceNoteFormat = keyof typeof voiceNoteFormats;

export function voiceNoteFormat(value: unknown): value is VoiceNoteFormat {
  return typeof value === "string" && Object.hasOwn(voiceNoteFormats, value);
}
