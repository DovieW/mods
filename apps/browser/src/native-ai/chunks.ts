import { Buffer } from "node:buffer";
import type { MeetingPreferences } from "../contracts/meeting";
import { meetingSampleRate } from "../contracts/meeting-audio";
import { AiFailure, type AudioSession, type Emit, speech } from "./protocol";

function mergeOverlap(
  previous: string,
  current: string,
  overlapSeconds: number,
) {
  if (!overlapSeconds || !previous) return current;
  const words = (text: string) => [
    ...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu),
  ];
  const before = words(previous);
  const after = words(current);
  // Require at least three matching words and avoid consuming an entire new turn.
  for (
    let count = Math.min(
      before.length,
      after.length - 1,
      Math.ceil(overlapSeconds * 5),
    );
    count >= 3;
    count--
  ) {
    if (
      before
        .slice(-count)
        .every(
          (word, index) =>
            word[0].toLowerCase() === after[index]?.[0].toLowerCase(),
        )
    ) {
      const next = after[count];
      if (next) return current.slice(next.index).trimStart();
    }
  }
  return current;
}

export function chunkSession(
  preferences: MeetingPreferences,
  transcribe: (pcm: Buffer, signal: AbortSignal) => Promise<string>,
  emit: Emit,
  fail: (error: unknown) => void,
): AudioSession {
  const buffer = Buffer.alloc(preferences.chunkSeconds * meetingSampleRate * 2);
  const retained = preferences.overlapSeconds * meetingSampleRate * 2;
  const cancel = new AbortController();
  let used = 0;
  let overlap = 0;
  let queued = 0;
  let queue = Promise.resolve();
  let previous = "";
  let previousSequence = 0;
  let sequence = 0;

  function flush() {
    if (used <= overlap || cancel.signal.aborted) return;
    const spoken = speech(buffer.subarray(overlap, used));
    const captured = spoken ? Buffer.from(buffer.subarray(0, used)) : null;
    const priorOverlap = overlap;
    overlap = Math.min(used - overlap, retained);
    buffer.copyWithin(0, used - overlap, used);
    used = overlap;
    const id = ++sequence;
    if (!captured) return;
    if (queued >= 4) {
      fail(new AiFailure("capture_delayed"));
      return;
    }
    queued++;
    queue = queue
      .then(async () => {
        if (cancel.signal.aborted) return;
        const text = await transcribe(captured, cancel.signal);
        cancel.signal.throwIfAborted();
        if (text) {
          const seconds = priorOverlap / (meetingSampleRate * 2);
          const addition =
            previousSequence === id - 1
              ? mergeOverlap(previous, text, seconds)
              : text;
          emit("transcript", addition);
          previous = text;
          previousSequence = id;
        }
      })
      .catch((error: unknown) => {
        if (!cancel.signal.aborted) fail(error);
      })
      .finally(() => {
        queued--;
      });
  }
  return {
    audio(pcm) {
      for (let offset = 0; offset < pcm.length && !cancel.signal.aborted;) {
        const copied = pcm.copy(buffer, used, offset);
        offset += copied;
        used += copied;
        if (used === buffer.length) flush();
      }
    },
    flush,
    async finish() {
      flush();
      await queue;
    },
    abort() {
      cancel.abort();
    },
  };
}
