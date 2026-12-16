import { Buffer } from "node:buffer";
import type { MeetingPreferences } from "../contracts/meeting";
import { createBatch } from "@doview/kol-speech";
import { AiFailure, type AudioSession, type Emit } from "./protocol";

export function chunkSession(
  preferences: MeetingPreferences,
  transcribe: (pcm: Buffer, signal: AbortSignal) => Promise<string>,
  emit: Emit,
  fail: (error: unknown) => void,
): AudioSession {
  const batch = createBatch({
    ...preferences,
    transcribe: (pcm, signal) => transcribe(Buffer.copyBytesFrom(pcm), signal),
    text: (text) => {
      emit("transcript", text);
    },
    fail: (error) => {
      fail(
        error instanceof AiFailure ? error : new AiFailure("capture_delayed"),
      );
    },
  });
  return {
    audio(pcm) {
      batch.write(new Int16Array(Uint8Array.from(pcm).buffer));
    },
    flush: batch.flush,
    finish: () => batch.finish(),
    abort: batch.abort,
  };
}
