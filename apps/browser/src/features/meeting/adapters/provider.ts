import type { MeetingPreferences } from "../../../contracts/meeting";
import {
  readAiProviderProfile,
  providerCredential,
} from "../../ai-provider/public-settings";
import { mergeOverlap } from "../../../contracts/meeting-audio";
import { wave, voiced } from "../domain/audio";

export type Events = {
  text: (value: string, draft: boolean, at?: number) => void;
  gap: () => void;
  fail: (message: string) => void;
};
export type AudioSink = {
  audio: (pcm: string) => void;
  flush: () => void;
  stop: (flush: boolean) => Promise<void>;
  close: () => void;
};

export async function browserTranscriber(
  prefs: MeetingPreferences,
  events: Events,
  profileId: string,
): Promise<AudioSink> {
  const cancel = new AbortController();
  const profile = await readAiProviderProfile();
  if (profile.id !== profileId) throw Error("Transcription profile changed.");
  const key = await providerCredential(profile, cancel.signal);
  const base = profile.settings.base;
  const headers = key ? { Authorization: "Bearer " + key } : undefined;
  const options = {
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  } as const;
  if (prefs.mode === "realtime") {
    return realtime(
      base,
      async () => {
        const response = await fetch(base + "/realtime/client_secrets", {
          ...options,
          signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(10000)]),
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            session: {
              type: "transcription",
              audio: {
                input: {
                  transcription: { model: prefs.realtimeModel },
                  turn_detection: null,
                },
              },
            },
          }),
        });
        const result: unknown = response.ok ? await response.json() : undefined;
        if (
          !result ||
          typeof result !== "object" ||
          !("value" in result) ||
          typeof result.value !== "string"
        )
          throw Error(
            "Realtime isn’t available with this provider. Check the model or choose Chunks.",
          );
        return result.value;
      },
      prefs.realtimeModel,
      events,
      cancel,
    );
  }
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
    if (pending >= 4)
      throw Error("Transcription fell behind. Check your connection.");
    pending++;
    queue = queue
      .then(async () => {
        if (cancel.signal.aborted) return;
        const form = new FormData();
        form.set(
          "file",
          new Blob([wave(pcm)], { type: "audio/wav" }),
          "meeting.wav",
        );
        form.set("model", prefs.chunkModel);
        const response = await fetch(base + "/audio/transcriptions", {
          ...options,
          method: "POST",
          headers: headers ?? {},
          body: form,
          signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(25000)]),
        });
        if (!response.ok)
          throw Error(
            "Transcription failed (HTTP " +
              String(response.status) +
              "). Check your provider and model.",
          );
        const value: unknown = await response.json();
        if (
          !value ||
          typeof value !== "object" ||
          !("text" in value) ||
          typeof value.text !== "string"
        )
          throw Error("Invalid transcription response.");
        cancel.signal.throwIfAborted();
        if (value.text.trim()) {
          const text = value.text.trim();
          events.text(mergeOverlap(last, text, retained / 24000), false, at);
          last = text;
        }
      })
      .catch((error: unknown) => {
        if (!cancel.signal.aborted) {
          cancel.abort();
          events.fail(
            error instanceof Error ? error.message : "Transcription failed.",
          );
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
function decode(pcm: string) {
  const bytes = Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0));
  return new Int16Array(bytes.buffer);
}
async function realtime(
  base: string,
  token: () => Promise<string>,
  model: string,
  events: Events,
  cancel: AbortController,
): Promise<AudioSink> {
  let ws: WebSocket | undefined,
    ready = false,
    stopping = false,
    attempt = 0,
    buffered = 0,
    quiet = 0,
    pending = 0;
  const turns = new Map<string, { text: string; complete: boolean }>();
  const committed = new Map<string, number>();
  const positions: number[] = [];
  const finished = Promise.withResolvers<undefined>();
  const close = () => {
    stopping = true;
    cancel.abort();
    ws?.close();
    finished.resolve(undefined);
  };
  async function connect() {
    const secret = await token();
    cancel.signal.throwIfAborted();
    const socket = new WebSocket(
      base.replace(/^http/, "ws") + "/realtime?intent=transcription",
      ["realtime", "openai-insecure-api-key." + secret],
    );
    ws = socket;
    const started = Promise.withResolvers<undefined>();
    const timer = setTimeout(() => {
      started.reject(Error("Realtime connection timed out."));
      socket.close();
    }, 10000);
    socket.onopen = () => {
      socket.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "transcription",
            audio: {
              input: {
                format: { type: "audio/pcm", rate: 24000 },
                transcription: { model },
                turn_detection: null,
              },
            },
          },
        }),
      );
    };
    socket.onmessage = ({ data }: MessageEvent<string>) => {
      if (ws !== socket || typeof data !== "string" || data.length > 262144)
        return;
      try {
        const m = JSON.parse(data) as {
          type: string;
          item_id: string;
          transcript?: string;
          delta?: string;
        };
        if (m.type === "session.updated") {
          ready = true;
          started.resolve(undefined);
          return;
        }
        if (m.type === "error" || m.type.endsWith("transcription.failed"))
          throw Error();
        if (
          !m.item_id ||
          !(
            m.type === "input_audio_buffer.committed" ||
            m.type.endsWith("transcription.delta") ||
            m.type.endsWith("transcription.completed")
          )
        )
          return;
        // Deltas may precede the commit. Only the ordered commit acknowledgements
        // establish positions, since later turns can finish first.
        const turn = turns.get(m.item_id) ?? { text: "", complete: false };
        turns.set(m.item_id, turn);
        if (turns.size > 20) throw Error();
        if (m.type === "input_audio_buffer.committed")
          committed.set(m.item_id, positions.shift() ?? Date.now());
        if (m.type.endsWith("transcription.delta"))
          turn.text = (turn.text + (m.delta ?? "")).slice(0, 16000);
        if (m.type.endsWith("transcription.completed")) {
          turn.complete = true;
          turn.text = m.transcript ?? turn.text;
        }
        for (const [id, at] of committed) {
          const item = turns.get(id);
          if (!item?.complete) break;
          turns.delete(id);
          committed.delete(id);
          pending--;
          events.text(item.text, false, at);
        }
        events.text(
          [...turns.values()]
            .map((v) => v.text)
            .join(" ")
            .slice(0, 16000),
          true,
        );
        if (stopping && !pending) finished.resolve(undefined);
      } catch {
        started.reject(Error("Check realtime transcription settings."));
        if (ready) events.fail("Realtime transcription failed.");
        close();
      }
    };
    socket.onclose = () => {
      const wasReady = ready;
      ready = false;
      if (!wasReady) {
        started.reject(Error("Realtime could not connect. Try Chunks."));
        return;
      }
      if (stopping) {
        if (pending)
          events.fail("Connection closed before the last passage arrived.");
        finished.resolve(undefined);
        return;
      }
      turns.clear();
      committed.clear();
      positions.length = 0;
      buffered = quiet = pending = 0;
      events.gap();
      if (++attempt > 2) {
        events.fail("Realtime disconnected repeatedly.");
        return;
      }
      void connect().catch(() => {
        events.fail("Couldn’t reconnect realtime transcription.");
      });
    };
    await started.promise.finally(() => {
      clearTimeout(timer);
    });
  }
  await connect();
  function flush() {
    if (!ready || buffered < 2400) return;
    pending++;
    positions.push(Date.now() - buffered / 24);
    buffered = quiet = 0;
    ws?.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
  }
  return {
    audio(pcm) {
      if (!ready || !ws || stopping) return;
      if (pending >= 12 || ws.bufferedAmount > 384000)
        throw Error("Realtime transcription fell behind.");
      const data = decode(pcm),
        speech = voiced(data);
      if (!speech && !buffered) return;
      buffered += data.length;
      quiet = speech ? 0 : quiet + data.length;
      ws.send(
        JSON.stringify({ type: "input_audio_buffer.append", audio: pcm }),
      );
      if (quiet >= 14400 || buffered >= 360000) flush();
    },
    flush,
    async stop(send) {
      stopping = true;
      if (send) {
        flush();
        if (pending) await finished.promise;
      }
      close();
    },
    close,
  };
}
