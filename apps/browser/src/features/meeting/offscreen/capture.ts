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
  });
}

async function captureTab(id: string, streamId: string, released: () => void) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: false,
    audio: {
      mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId },
    } as MediaTrackConstraints,
  });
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

  async function stop(flush: boolean) {
    if (closed) return;
    closed = true;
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
        ...(failure ? { failure } : {}),
      })
      .catch(() => {});
  }

  try {
    audio = new AudioContext({ sampleRate: 48000 });
    const source = audio.createMediaStreamSource(stream);
    source.connect(audio.destination);
    await audio.audioWorklet.addModule(chrome.runtime.getURL("meeting-pcm.js"));
    processor = new AudioWorkletNode(audio, "browser-mods-meeting", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
    });
    // The recording branch emits silence. The original source is routed separately.
    source.connect(processor).connect(audio.destination);
    processor.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === "flushed") {
        pendingFlush?.();
        return;
      }
      if (!(data instanceof ArrayBuffer) || (closed && !pendingFlush)) return;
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
    return { stop, flush: flushAudio };
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    await audio?.close().catch(() => {});
    throw error;
  }
}

export function registerMeetingCapture() {
  let active:
    { id: string; operation: ReturnType<typeof captureTab> } | undefined;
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
      !("id" in message) ||
      typeof message.id !== "string"
    )
      return;
    const id = message.id;
    if (message.type === "meeting-stop") {
      if (active?.id !== id) return;
      const flush = "flush" in message && message.flush === true;
      const operation = active.operation;
      active = undefined;
      void operation.then((capture) => capture.stop(flush)).catch(() => {});
      respond({ ok: true });
      return;
    }
    if (message.type === "meeting-flush" && active?.id === id) {
      void active.operation
        .then((capture) => capture.flush())
        .then(
          () => {
            respond({ ok: true });
          },
          () => {
            respond({ ok: false });
          },
        );
      return true;
    }
    if (
      message.type !== "meeting-start" ||
      !("streamId" in message) ||
      typeof message.streamId !== "string" ||
      message.streamId.length > 1024
    )
      return;
    if (active) {
      respond({ ok: false });
      return;
    }
    const operation = captureTab(id, message.streamId, () => {
      if (active?.id === id) active = undefined;
    });
    active = { id, operation };
    void operation.then(
      () => {
        respond({ ok: true });
      },
      () => {
        if (active?.id === id) active = undefined;
        respond({ ok: false });
      },
    );
    return true;
  });
}
