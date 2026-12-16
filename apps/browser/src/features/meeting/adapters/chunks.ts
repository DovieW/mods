import { mergeOverlap } from "../../../contracts/meeting-audio";
import type { MeetingPreferences } from "../../../contracts/meeting";
import { voiced } from "../domain/audio";
import type { AudioSink, Events } from "./provider";
export function chunkSink(
  prefs: MeetingPreferences,
  events: Events,
  cancel: AbortController,
  transcribe: (pcm: Int16Array) => Promise<string>,
): AudioSink {
  const samples = new Int16Array(prefs.chunkSeconds * 24000);
  let used = 0,
    overlap = 0,
    pending = 0,
    last = "",
    started = Date.now();
  let queue: Promise<void> = Promise.resolve();
  function flush() {
    if (used <= overlap) return;
    const pcm = voiced(samples.subarray(overlap, used))
      ? samples.slice(0, used)
      : undefined;
    const at = started;
    const retained = overlap;
    overlap = Math.min(used - overlap, prefs.overlapSeconds * 24000);
    samples.copyWithin(0, used - overlap, used);
    used = overlap;
    started = Date.now() - overlap / 24;
    if (!pcm) {
      overlap = used = 0;
      started = Date.now();
      return;
    }
    if (pending >= (prefs.chunkSeconds > 60 ? 2 : 4))
      throw Error("Transcription fell behind. Check your connection.");
    pending++;
    queue = queue
      .then(async () => {
        if (cancel.signal.aborted) return;
        const text = (await transcribe(pcm)).trim();
        cancel.signal.throwIfAborted();
        if (text) {
          events.text(mergeOverlap(last, text, retained / 24000), false, at);
          last = text;
        }
      })
      .catch((error: unknown) => {
        if (!cancel.signal.aborted) {
          events.fail(
            error instanceof Error ? error.message : "Transcription failed.",
          );
          cancel.abort();
        }
      })
      .finally(() => {
        pending--;
      });
  }
  return {
    audio(pcm) {
      const data = decode(pcm);
      for (let offset = 0; offset < data.length;) {
        const len = Math.min(samples.length - used, data.length - offset);
        samples.set(data.subarray(offset, offset + len), used);
        used += len;
        offset += len;
        if (used === samples.length) flush();
      }
    },
    flush,
    async stop(send) {
      if (send) {
        flush();
        await queue;
      } else cancel.abort();
    },
    close() {
      cancel.abort();
    },
  };
}
export function decode(pcm: string) {
  const bytes = Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0));
  return new Int16Array(bytes.buffer);
}
