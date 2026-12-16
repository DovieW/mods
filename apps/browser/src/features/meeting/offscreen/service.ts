import type { MeetingPreferences } from "../../../contracts/meeting";
import type { SpeechModel } from "../../../contracts/meeting-services";
import type { AudioSink, Events } from "../adapters/provider";
import { chunkSink } from "../adapters/chunks";
import { wave } from "../domain/audio";

type Start = {
  type: "open";
  model: SpeechModel;
  prefs: MeetingPreferences;
  key: string;
  temporary: boolean;
};

export function openService(id: string) {
  const port = chrome.runtime.connect({ name: "mods.meeting." + id });
  const cancel = new AbortController();
  let sink: AudioSink | undefined;
  function send(type: string) {
    if (type === "error" || !cancel.signal.aborted) {
      try {
        port.postMessage({ type });
      } catch {
        cancel.abort();
      }
    }
  }
  const events: Events = {
    text(text, partial, at) {
      if (!cancel.signal.aborted)
        port.postMessage({ type: "text", text, partial, at });
    },
    gap() {
      send("error");
    },
    fail() {
      send("error");
    },
  };
  port.onDisconnect.addListener(() => {
    cancel.abort();
    sink?.close();
  });
  port.onMessage.addListener(
    (
      m:
        | Start
        | { type: "audio"; pcm: string }
        | { type: "flush" }
        | { type: "stop"; flush: boolean },
    ) => {
      async function handle() {
        if (m.type === "open") {
          sink = await connect(m, events, cancel);
          if (cancel.signal.aborted) sink.close();
          else send("ready");
        } else if (sink) {
          if (m.type === "audio") {
            sink.audio(m.pcm);
            send("ack");
          } else if (m.type === "flush") sink.flush();
          else {
            await sink.stop(m.flush);
            send("done");
          }
        }
      }
      void handle().catch(() => {
        send("error");
      });
    },
  );
}

async function connect(
  { key, model, prefs, temporary }: Start,
  events: Events,
  cancel: AbortController,
): Promise<AudioSink> {
  if (model === "whisper-large-v3-turbo" || model === "whisper-large-v3") {
    const { default: Groq } = await import("groq-sdk");
    const client = new Groq({
      apiKey: key,
      dangerouslyAllowBrowser: true,
      maxRetries: 0,
      timeout: 45000,
      fetchOptions: { credentials: "omit", redirect: "error" },
    });
    return chunkSink(prefs, events, cancel, async (pcm) => {
      const response = await client.audio.transcriptions.create(
        {
          file: new File([wave(pcm)], "meeting.wav", { type: "audio/wav" }),
          model,
          response_format: "json",
        },
        { signal: cancel.signal },
      );
      return response.text;
    });
  }
  const { streaming } = await import("./streaming");
  return streaming(model, key, events, cancel.signal, temporary);
}
