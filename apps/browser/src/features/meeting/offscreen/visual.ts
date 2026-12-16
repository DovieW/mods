import { appendPassage } from "../adapters/library";

function release(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}
async function compressed(source: ImageBitmap | HTMLVideoElement) {
  const w =
    source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const h =
    source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const scale = Math.min(1, 1920 / Math.max(w, h));
  const canvas = new OffscreenCanvas(
    Math.round(w * scale),
    Math.round(h * scale),
  );
  const ctx = canvas.getContext("2d");
  if (!ctx || !w || !h) throw Error("No visible image to capture.");
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({ type: "image/webp", quality: 0.86 });
}
export function visualCapture() {
  let active: { id: string; finish: () => Promise<void> } | undefined;
  let opening = false;
  async function stop(id: string) {
    if (active?.id === id) await active.finish();
  }
  async function capture(id: string, message: Record<string, unknown>) {
    const { kind, streamId, image, profile, at } = message;
    if (kind === "end") return stop(id);
    if (
      typeof profile !== "string" ||
      typeof at !== "number" ||
      opening ||
      (kind === "clip" && active)
    )
      throw Error("A capture is already starting.");
    const save = (type: "image" | "clip", blob: Blob) =>
      appendPassage(
        id,
        profile,
        {
          kind: type,
          at,
          text: type === "clip" ? "Screen clip" : "Screenshot",
        },
        blob,
      );
    if (
      kind === "image" &&
      typeof image === "string" &&
      image.startsWith("data:image/png")
    ) {
      const bitmap = await createImageBitmap(await (await fetch(image)).blob());
      try {
        await save("image", await compressed(bitmap));
      } finally {
        bitmap.close();
      }
      return;
    }
    if (typeof streamId !== "string" || !streamId)
      throw Error("Choose a display source.");
    opening = true;
    let source: MediaStream | undefined;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: "desktop",
            chromeMediaSourceId: streamId,
            ...(kind === "clip"
              ? { maxWidth: 1280, maxHeight: 720, maxFrameRate: 10 }
              : {}),
          },
        } as MediaTrackConstraints,
      });
      source = stream;
      if (kind === "image") {
        const video = document.createElement("video");
        video.muted = true;
        video.srcObject = stream;
        await Promise.race([
          video.play(),
          new Promise<never>((_, reject) =>
            setTimeout(() => {
              reject(Error("No video frame received."));
            }, 5000),
          ),
        ]);
        await save("image", await compressed(video));
        return;
      }
      const recorder = new MediaRecorder(stream, {
        mimeType: MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
          ? "video/webm;codecs=vp9"
          : "video/webm",
        videoBitsPerSecond: 750000,
      });
      const chunks: Blob[] = [];
      let bytes = 0,
        failed = false;
      const done = Promise.withResolvers<undefined>();
      const finish = () => {
        if (recorder.state === "recording") recorder.stop();
        release(stream);
        return done.promise;
      };
      const auto = () => {
        void finish().catch(() => {});
      };
      recorder.ondataavailable = (e) => {
        if (e.data.size) {
          chunks.push(e.data);
          bytes += e.data.size;
          if (bytes >= 32 * 1024 * 1024) auto();
        }
      };
      recorder.onerror = () => {
        failed = true;
        auto();
      };
      recorder.onstop = () => {
        release(stream);
        const write =
          failed || !bytes
            ? Promise.reject(new Error("Empty clip"))
            : save("clip", new Blob(chunks, { type: "video/webm" }));
        void write.then(
          () => {
            settle();
          },
          () => {
            settle("Couldn’t save this clip. Check disk space.");
          },
        );
      };
      function settle(error?: string) {
        active = undefined;
        void chrome.runtime
          .sendMessage({ type: "mods.meeting.clip-ended", id, error })
          .catch(() => {});
        if (error) done.reject(Error(error));
        else done.resolve(undefined);
      }
      for (const track of stream.getTracks()) track.onended = auto;
      recorder.start(1000);
      active = { id, finish };
      source = undefined;
      void done.promise.catch(() => {});
    } finally {
      opening = false;
      if (source) release(source);
    }
  }
  return { capture, stop };
}
