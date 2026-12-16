import type { AudioSink, Events } from "../adapters/provider";
import type { SpeechModel } from "../../../contracts/meeting-services";

// Only an isolated extension page can reach the service port. Exchange the
// saved credential for a short-lived socket token, never put a key in a URL.
async function ticket(model: string, key: string, signal: AbortSignal) {
  const assembly = model === "assemblyai-stt-3-7-realtime";
  const deepgram = model === "nova-3";
  if (!assembly && !deepgram && model !== "scribe_v3_live")
    throw Error("Unsupported model.");
  const response = await fetch(
    assembly
      ? "https://streaming.assemblyai.com/v3/token?expires_in_seconds=60"
      : deepgram
        ? "https://api.deepgram.com/v1/auth/grant"
        : "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe",
    {
      method: assembly ? "GET" : "POST",
      headers: assembly
        ? { Authorization: key }
        : deepgram
          ? { Authorization: "Token " + key }
          : { "xi-api-key": key },
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
    },
  );
  if (!response.ok) throw Error("Couldn’t start streaming.");
  const result = (await response.json()) as Record<string, unknown>;
  const token = deepgram ? result.access_token : result.token;
  if (typeof token !== "string" || !token)
    throw Error("Missing session token.");
  return token;
}
const bytes = (pcm: string) =>
  Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0));
export async function streaming(
  selected: SpeechModel,
  key: string,
  events: Events,
  signal: AbortSignal,
  temporary = false,
): Promise<AudioSink> {
  const model = selected.slice("browser:".length);
  const token = temporary ? key : await ticket(model, key, signal);
  let ending = false;
  const finished = Promise.withResolvers<undefined>();
  const fail = () => {
    if (!signal.aborted) events.fail("Live transcription interrupted.");
    finished.resolve(undefined);
  };
  const closed = () => {
    if (!ending) fail();
    else finished.resolve(undefined);
  };
  if (model === "assemblyai-stt-3-7-realtime") {
    const { StreamingTranscriber } = await import("assemblyai/streaming");
    signal.throwIfAborted();
    const stream = new StreamingTranscriber({
      token,
      speechModel: model,
      sampleRate: 24000,
    });
    function close() {
      ending = true;
      void stream.close(false).catch(() => {});
    }
    signal.addEventListener("abort", close, { once: true });
    let last = -1;
    stream.on("turn", (m) => {
      if (m.turn_order <= last) return;
      if (m.end_of_turn) last = m.turn_order;
      events.text(m.transcript, !m.end_of_turn);
    });
    stream.on("error", fail);
    stream.on("close", closed);
    await stream.connect();
    return {
      audio(pcm) {
        stream.sendAudio(bytes(pcm).buffer);
      },
      flush() {
        stream.forceEndpoint();
      },
      async stop(send) {
        ending = true;
        await stream.close(send, 8000);
      },
      close,
    };
  }
  if (model === "nova-3") {
    const { DeepgramClient } = await import("@deepgram/sdk");
    signal.throwIfAborted();
    const client = new DeepgramClient({ accessToken: token });
    const stream = await client.listen.v1.connect({
      model,
      encoding: "linear16",
      sample_rate: 24000,
      interim_results: "true",
      smart_format: "true",
      language: "multi",
      reconnectAttempts: 0,
      abortSignal: signal,
    });
    function close() {
      ending = true;
      stream.close();
    }
    signal.addEventListener("abort", close, { once: true });
    stream.on("message", (m) => {
      if (m.type === "Results") {
        const text = m.channel.alternatives[0]?.transcript;
        if (text) events.text(text, !m.is_final);
      }
      if (m.type === "Metadata" && ending) finished.resolve(undefined);
    });
    stream.on("error", fail);
    stream.on("close", closed);
    stream.connect();
    await stream.waitForOpen();
    return {
      audio(pcm) {
        stream.sendMedia(bytes(pcm));
      },
      flush() {
        stream.sendFinalize({ type: "Finalize" });
      },
      async stop(send) {
        ending = true;
        if (send) {
          stream.sendCloseStream({ type: "CloseStream" });
          await finished.promise;
        }
      },
      close,
    };
  }
  const { Scribe, AudioFormat, CommitStrategy, RealtimeEvents } =
    await import("@elevenlabs/client");
  signal.throwIfAborted();
  const stream = Scribe.connect({
    token,
    modelId: model,
    audioFormat: AudioFormat.PCM_24000,
    sampleRate: 24000,
    commitStrategy: CommitStrategy.VAD,
  });
  const ready = Promise.withResolvers<undefined>();
  let pending = false;
  function close() {
    ending = true;
    stream.close();
  }
  signal.addEventListener("abort", close, { once: true });
  stream.on(RealtimeEvents.SESSION_STARTED, () => {
    ready.resolve(undefined);
  });
  stream.on(RealtimeEvents.PARTIAL_TRANSCRIPT, (m) => {
    events.text(m.text, true);
  });
  stream.on(RealtimeEvents.COMMITTED_TRANSCRIPT, (m) => {
    pending = false;
    events.text(m.text, false);
    if (ending) finished.resolve(undefined);
  });
  stream.on(RealtimeEvents.ERROR, () => {
    ready.reject(Error());
    fail();
  });
  stream.on(RealtimeEvents.CLOSE, () => {
    ready.reject(Error());
    closed();
  });
  await ready.promise;
  return {
    audio(pcm) {
      stream.send({ audioBase64: pcm, sampleRate: 24000 });
      pending = true;
    },
    flush() {
      if (pending) stream.commit();
    },
    async stop(send) {
      ending = true;
      if (send && pending) {
        stream.commit();
        await Promise.race([
          finished.promise,
          new Promise<void>((resolve) => setTimeout(resolve, 4000)),
        ]);
      }
    },
    close,
  };
}
