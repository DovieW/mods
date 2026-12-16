import { isSpeechModel, type SpeechModel } from "./meeting-services";
import * as z from "zod/mini";

export const meetingKey = "mods.meeting.current";
export const meetingPreferencesKey = "mods.meeting.preferences";
const maxMeetingTranscript = 180_000;
export const chunkModel = "gpt-transcribe";
export const realtimeModel = "gpt-live-transcribe";

const modelId = z.string().check(z.regex(/^[a-zA-Z0-9][\w.:/-]{0,149}$/));
export const meetingPreferences = z
  .object({
    mode: z.literal(["chunks", "realtime"]),
    chunkModel: modelId,
    realtimeModel: modelId,
    chunkSeconds: z.int().check(z.minimum(2), z.maximum(480)),
    overlapSeconds: z
      .number()
      .check(z.minimum(0), z.maximum(5), z.multipleOf(0.5)),
    silenceMinutes: z.optional(z.int().check(z.minimum(0), z.maximum(120))),
    pauseMinutes: z.optional(z.int().check(z.minimum(1), z.maximum(120))),
    meetingMinutes: z.int().check(z.minimum(0), z.maximum(480)),
  })
  .check(z.refine((value) => value.overlapSeconds < value.chunkSeconds));
export type MeetingPreferences = z.infer<typeof meetingPreferences>;
export const defaultMeetingPreferences: MeetingPreferences = {
  mode: "chunks",
  chunkModel,
  realtimeModel,
  chunkSeconds: 6,
  overlapSeconds: 0,
  meetingMinutes: 0,
};

const textList = z
  .array(z.string().check(z.maxLength(4000)))
  .check(z.maxLength(60));
export const meetingNotes = z.object({
  summary: z.string().check(z.maxLength(8000)),
  decisions: textList,
  actions: textList,
});

export const meetingState = z.object({
  id: z.uuid(),
  source: z.literal(["tab", "desktop", "window", "microphone"]),
  phase: z.literal([
    "starting",
    "recording",
    "paused",
    "finishing",
    "complete",
  ]),
  started: z.number(),
  profile: z.optional(z.string()),
  engine: z.optional(z.literal(["browser", "native"])),
  mic: z.optional(z.string()),
  loopback: z.optional(z.boolean()),
  muted: z.optional(z.boolean()),
  safeEnd: z.optional(z.number()),
  clip: z.optional(z.number()),
  revision: z.optional(z.number()),
  transcript: z.string().check(z.maxLength(maxMeetingTranscript)),
  draft: z.optional(z.string().check(z.maxLength(16_000))),
  mode: z.optional(z.literal(["chunks", "realtime"])),
  timedOut: z.optional(z.boolean()),
  notes: z.optional(meetingNotes),
  failure: z.optional(z.string().check(z.maxLength(400))),
  owner: z.optional(
    z.object({ id: z.int(), url: z.string().check(z.maxLength(16000)) }),
  ),
});
export type MeetingState = z.infer<typeof meetingState>;

export const captureOptions = z.object({
  desktopRoute: z.optional(
    z.object({
      name: z.string(),
      account: z.string(),
      kind: z.literal([
        "openai",
        "groq",
        "assemblyai",
        "deepgram",
        "elevenlabs",
      ]),
      model: z.string(),
    }),
  ),
  speechModel: z.optional(z.custom<SpeechModel>(isSpeechModel)),
  source: z.literal(["tab", "desktop", "window", "microphone"]),
  engine: z.literal(["browser", "native"]),
  mic: z.string().check(z.maxLength(256)),
  streamId: z.optional(z.string().check(z.maxLength(2048))),
  target: z.optional(z.int()),
  loopback: z.optional(z.boolean()),
});
export type CaptureOptions = z.infer<typeof captureOptions>;
export type MeetingRecord = Pick<
  MeetingState,
  "id" | "source" | "started" | "mode" | "notes" | "engine" | "failure"
> & {
  profile: string;
  title: string;
  groups: string[];
  archived: boolean;
  count: number;
  ended?: number;
  workflow?: "meeting" | "dictation" | "file" | "voice";
  destination?: "local" | "kol";
  revision?: number;
  localVersion?: number;
};
export type Passage = {
  meeting: string;
  seq: number;
  at: number;
  kind: "speech" | "note" | "bookmark" | "gap" | "image" | "clip" | "audio";
  text: string;
  file?: string;
  size?: number;
  audioFormat?: import("./voice-notes").VoiceNoteFormat;
};
export type MeetingLink = {
  id: string;
  title: string;
  profile: string;
  file?: string;
  at?: number;
};
export function timestamp(ms: number) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
