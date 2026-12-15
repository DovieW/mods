import * as z from "zod/mini";

export const meetingKey = "mods.meeting.current";
export const meetingPreferencesKey = "mods.meeting.preferences";
export const maxMeetingTranscript = 180_000;
export const chunkModel = "gpt-transcribe";
export const realtimeModel = "gpt-live-transcribe";

const modelId = z.string().check(z.regex(/^[a-zA-Z0-9][\w.:/-]{0,149}$/));
export const meetingPreferences = z
  .object({
    mode: z.literal(["chunks", "realtime"]),
    chunkModel: modelId,
    realtimeModel: modelId,
    chunkSeconds: z.int().check(z.minimum(2), z.maximum(60)),
    overlapSeconds: z
      .number()
      .check(z.minimum(0), z.maximum(5), z.multipleOf(0.5)),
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
  source: z.literal(["tab", "desktop"]),
  phase: z.literal(["starting", "recording", "finishing", "complete"]),
  started: z.number(),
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
