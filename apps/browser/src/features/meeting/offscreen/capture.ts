import { voiced } from "../domain/audio";
import { openService } from "./service";
import { visualCapture } from "./visual";
function sendChunk(id: string, buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return chrome.runtime.sendMessage<
    unknown,
    { ok?: boolean; error?: string } | undefined
  >({
    type: "mods.meeting.chunk",
    id,
    pcm: btoa(binary),
    voiced: voiced(new Int16Array(buffer)),
  });
}

async function captureTab(
  id: string,
  request: Record<string, unknown>,
  released: () => void,
) {
  const { streamId, display } = request;
  const constraint = {
    mandatory: {
      chromeMediaSource: display ? "desktop" : "tab",
      chromeMediaSourceId: streamId,
    },
  } as MediaTrackConstraints;
  const stream = streamId
    ? await navigator.mediaDevices.getUserMedia({
        video: display ? constraint : false,
        audio: constraint,
      })
    : new MediaStream();
  for (const track of stream.getVideoTracks()) track.stop();
  if (streamId && !stream.getAudioTracks().length)
    throw Error("No shared audio. Select Share audio in the picker.");
  let input: MediaStream | undefined,
    device = "",
    paused = false,
    muted = false;
  let micSource: MediaStreamAudioSourceNode | undefined;
  const levels = new BroadcastChannel("mods.meeting.levels");
  let meter: AnalyserNode | undefined, micMeter: AnalyserNode | undefined;
  const values = new Uint8Array(256);
  function level(node?: AnalyserNode) {
    if (!node) return 0;
    node.getByteTimeDomainData(values);
    let peak = 0;
    for (const x of values) peak = Math.max(peak, Math.abs(x - 128));
    return Math.min(1, peak / 56);
  }
  function disconnect() {
    micSource?.disconnect();
    micMeter?.disconnect();
    for (const track of input?.getTracks() ?? []) track.stop();
    micSource = micMeter = input = undefined;
    device = "";
  }
  function isClosed() {
    return closed;
  }
  async function microphone(mic: string, mute: boolean) {
    if (!audio || !processor || closed) return;
    if (device !== mic) {
      if (!mic) disconnect();
      else {
        const next = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            ...(mic === "default" ? {} : { deviceId: { exact: mic } }),
          },
        });
        if (isClosed()) {
          next.getTracks().forEach((t) => {
            t.stop();
          });
          return;
        }
        disconnect();
        input = next;
        device = mic;
        micSource = audio.createMediaStreamSource(input);
        micMeter = audio.createAnalyser();
        micMeter.fftSize = 256;
        micSource.connect(micMeter).connect(processor);
        for (const track of input.getAudioTracks())
          track.onended = () => {
            if (input !== next) return;
            disconnect();
            void chrome.runtime
              .sendMessage({ type: "mods.meeting.mic-lost", id })
              .catch(() => {});
          };
      }
    }
    muted = mute;
    for (const track of input?.getAudioTracks() ?? [])
      track.enabled = !muted && !paused;
  }
  // Without a mic the paused mixer has no inputs. Its worker can go idle
  // before Safe Stop expires, so the owner of the tracks also enforces it.
  let pauseDeadline: ReturnType<typeof setTimeout> | undefined;
  function pause(value: boolean, graceMs?: number) {
    clearTimeout(pauseDeadline);
    if (value && graceMs && graceMs > 0)
      pauseDeadline = setTimeout(() => {
        if (paused) void stop(false, true);
      }, graceMs);
    paused = value;
    for (const track of input?.getAudioTracks() ?? [])
      track.enabled = !muted && !paused;
    if (paused) meter?.disconnect();
    else if (processor) meter?.connect(processor);
  }
  let audio: AudioContext | undefined;
  let closed = false;
  let working = 0;
  let failure = "";
  let queue = Promise.resolve();
  let pendingFlush: (() => void) | undefined;
  let flushOperation: Promise<void> | undefined;
  let processor: AudioWorkletNode | undefined;

  async function flushAudio() {
    if (processor) {
      const node = processor;
      flushOperation ??= new Promise<void>((resolve) => {
        const timeout = setTimeout(() => pendingFlush?.(), 350);
        pendingFlush = () => {
          clearTimeout(timeout);
          pendingFlush = undefined;
          resolve();
        };
        node.port.postMessage("flush");
      }).finally(() => {
        flushOperation = undefined;
      });
      await flushOperation;
    }
    await queue;
  }

  async function stop(flush: boolean, automatic = false) {
    if (closed) return;
    closed = true;
    clearTimeout(pauseDeadline);
    disconnect();
    levels.close();
    for (const track of stream.getTracks()) track.stop();
    if (flush) await flushAudio();
    processor?.port.close();
    await audio?.close().catch(() => {});
    await queue;
    released();
    await chrome.runtime
      .sendMessage({
        type: "mods.meeting.finished",
        id,
        automatic,
        ...(failure ? { failure } : {}),
      })
      .catch(() => {});
  }

  try {
    audio = new AudioContext({ sampleRate: 48000 });
    if (streamId) {
      const playback = audio.createMediaStreamSource(stream);
      if (!display) playback.connect(audio.destination);
      meter = audio.createAnalyser();
      meter.fftSize = 256;
      playback.connect(meter);
    }
    await audio.audioWorklet.addModule(chrome.runtime.getURL("meeting-pcm.js"));
    processor = new AudioWorkletNode(audio, "browser-mods-meeting", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
    });
    // The recording branch emits silence. The original source is routed separately.
    meter?.connect(processor);
    processor.connect(audio.destination);
    await microphone(typeof request.mic === "string" ? request.mic : "", false);
    processor.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === "flushed") {
        pendingFlush?.();
        return;
      }
      if (!(data instanceof ArrayBuffer) || (closed && !pendingFlush)) return;
      if (!closed)
        levels.postMessage({ id, output: level(meter), mic: level(micMeter) });
      if (working >= 24) {
        failure =
          "Transcription fell behind. Capture stopped and the transcript is available.";
        void stop(false);
        return;
      }
      working++;
      queue = queue
        .then(async () => {
          if (failure) return;
          try {
            const reply = await sendChunk(id, data);
            if (reply?.ok !== true) {
              failure =
                reply?.error ??
                "The captured tab changed or the meeting ended.";
              void stop(false);
            }
          } catch {
            failure = "Chrome lost the transcription connection.";
            void stop(false);
          }
        })
        .finally(() => {
          working--;
        });
    };
    for (const track of stream.getTracks())
      track.addEventListener(
        "ended",
        () => {
          void stop(true);
        },
        { once: true },
      );
    await audio.resume();
    return { stop, flush: flushAudio, microphone, pause };
  } catch (error) {
    disconnect();
    levels.close();
    for (const track of stream.getTracks()) track.stop();
    await audio?.close().catch(() => {});
    throw error;
  }
}

export function registerMeetingCapture() {
  let active:
    { id: string; operation: ReturnType<typeof captureTab> } | undefined;

  const visual = visualCapture();
  let pending = Promise.resolve();
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      sender.url !== chrome.runtime.getURL("background.js") ||
      !message ||
      typeof message !== "object" ||
      !("target" in message) ||
      message.target !== "offscreen" ||
      !("type" in message) ||
      typeof message.type !== "string" ||
      !message.type.startsWith("meeting-") ||
      !("id" in message) ||
      typeof message.id !== "string"
    )
      return;
    const { id, type } = message;
    const data = message as Record<string, unknown>;
    async function handle() {
      if (type === "meeting-visual") return visual.capture(id, data);
      if (type === "meeting-stop") {
        const current = active?.id === id ? active.operation : undefined;
        const media = visual.stop(id);
        if (current) await (await current).stop(data.flush === true);
        await media;
        return;
      }
      if (type === "meeting-start") {
        if (active) throw Error("Capture already running.");
        const operation = captureTab(id, data, () => {
          if (active?.id === id) active = undefined;
        });
        active = { id, operation };
        try {
          await operation;
        } catch (e) {
          active = undefined;
          throw e;
        }
        return;
      }
      if (active?.id !== id) throw Error("Audio source lost.");
      const session = await active.operation;
      if (type === "meeting-provider") {
        openService(id);
        return;
      }
      if (type === "meeting-flush") return session.flush();
      if (type === "meeting-pause") {
        session.pause(
          data.paused === true,
          typeof data.graceMs === "number" ? data.graceMs : undefined,
        );
        if (data.paused) await Promise.all([session.flush(), visual.stop(id)]);
        return;
      }
      if (type === "meeting-mic" && typeof data.mic === "string")
        return session.microphone(data.mic, data.muted === true);
      throw Error("Unknown audio action.");
    }
    pending = pending.then(handle).then(
      () => {
        respond({ ok: true });
      },
      (error: unknown) => {
        respond({
          ok: false,
          error: error instanceof Error ? error.message : "Capture failed.",
        });
      },
    );
    return true;
  });
}
