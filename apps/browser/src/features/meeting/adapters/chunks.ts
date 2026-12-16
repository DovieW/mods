import { createBatch } from "@doview/kol-speech";
import type { MeetingPreferences } from "../../../contracts/meeting";
import type { AudioSink, Events } from "./provider";
export function chunkSink(
  prefs: MeetingPreferences,
  events: Events,
  cancel: AbortController,
  transcribe: (pcm: Int16Array) => Promise<string>,
): AudioSink {
  const batch = createBatch({
    ...prefs,
    signal: cancel.signal,
    transcribe,
    text: (value, at) => {
      events.text(value, false, at);
    },
    fail(error) {
      events.fail(
        error instanceof Error ? error.message : "Transcription failed.",
      );
      cancel.abort();
    },
  });
  function close() {
    batch.abort();
    cancel.abort();
  }
  return {
    audio(pcm) {
      batch.write(decode(pcm));
    },
    flush: batch.flush,
    async stop(send) {
      if (send) await batch.finish();
      else close();
    },
    close,
  };
}
export function decode(pcm: string) {
  const bytes = Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0));
  return new Int16Array(bytes.buffer);
}
