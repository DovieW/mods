import { prepareDictation } from "../../ai-provider/public";

export async function recordDictation(signal: AbortSignal) {
  const transcribe = await prepareDictation(signal);
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const release = () => {
    stream.getTracks().forEach((track) => {
      track.stop();
    });
  };
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream, {
      mimeType: "audio/webm;codecs=opus",
    });
    const chunks: Blob[] = [];
    let bytes = 0;
    const abort = () => {
      if (recorder.state !== "inactive") recorder.stop();
      release();
    };
    signal.addEventListener("abort", abort, { once: true });
    const audio = new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = ({ data }) => {
        bytes += data.size;
        if (bytes > 24_000_000) {
          abort();
          reject(
            Error(
              "Recording exceeded the upload limit. Use a shorter dictation.",
            ),
          );
        } else chunks.push(data);
      };
      recorder.onerror = () => {
        abort();
        reject(Error("Microphone recording failed."));
      };
      recorder.onstop = () => {
        signal.removeEventListener("abort", abort);
        release();
        resolve(new Blob(chunks, { type: "audio/webm" }));
      };
    });
    recorder.start(1000);
    return {
      finish: abort,
      transcript: audio.then(async (blob) => {
        signal.throwIfAborted();
        return transcribe(blob);
      }),
    };
  } catch (error) {
    release();
    throw error;
  }
}
