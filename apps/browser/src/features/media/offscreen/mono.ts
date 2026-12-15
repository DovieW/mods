async function playMono(streamId: string) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: false,
    audio: {
      mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId },
    } as MediaTrackConstraints,
  });
  let audio: AudioContext | undefined;
  function stop() {
    for (const track of stream.getTracks()) track.stop();
    if (audio) void audio.close().catch(() => {});
  }
  try {
    audio = new AudioContext();
    const mono = new GainNode(audio, {
      gain: 1,
      channelCount: 1,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
    });
    audio
      .createMediaStreamSource(stream)
      .connect(mono)
      .connect(audio.destination);
    await audio.resume();
    return { stream, stop };
  } catch (reason) {
    stop();
    throw reason;
  }
}

export function registerOffscreenMono() {
  const playing = new Map<number, () => void>();
  const pending = new Map<number, AbortController>();
  function stop(tabId: number) {
    pending.get(tabId)?.abort();
    pending.delete(tabId);
    playing.get(tabId)?.();
    playing.delete(tabId);
  }

  chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      sender.url !== chrome.runtime.getURL("background.js") ||
      !raw ||
      typeof raw !== "object" ||
      !("target" in raw) ||
      raw.target !== "offscreen" ||
      !("type" in raw)
    )
      return false;
    if (raw.type === "mono-stop-all") {
      for (const id of [...pending.keys(), ...playing.keys()]) stop(id);
      respond({ ok: true });
      return false;
    }
    if (
      !("tabId" in raw) ||
      typeof raw.tabId !== "number" ||
      !Number.isSafeInteger(raw.tabId) ||
      raw.tabId < 0
    )
      return false;
    const tabId = raw.tabId;
    if (raw.type === "mono-stop") {
      stop(tabId);
      respond({ ok: true });
      return false;
    }
    if (
      raw.type !== "mono-start" ||
      !("streamId" in raw) ||
      typeof raw.streamId !== "string" ||
      raw.streamId.length > 1024
    )
      return false;
    if (pending.has(tabId) || playing.has(tabId)) {
      respond({ ok: false });
      return false;
    }
    const operation = new AbortController();
    pending.set(tabId, operation);
    void playMono(raw.streamId)
      .then(
        ({ stream, stop: release }) => {
          if (
            operation.signal.aborted ||
            !stream
              .getAudioTracks()
              .some((track) => track.readyState === "live")
          ) {
            release();
            return { ok: false };
          }
          playing.set(tabId, release);
          for (const track of stream.getTracks())
            track.addEventListener(
              "ended",
              () => {
                if (playing.get(tabId) === release) stop(tabId);
              },
              { once: true },
            );
          return { ok: true };
        },
        () => ({ ok: false }),
      )
      .then((result) => {
        if (pending.get(tabId) === operation) pending.delete(tabId);
        respond(result);
      });
    return true;
  });
}
