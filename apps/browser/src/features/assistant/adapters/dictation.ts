import {
  meetingProfile,
  policies,
  saveTranscript,
  prepareRecording,
} from "../../meeting/public";

export async function recordDictation(
  signal: AbortSignal,
  warn: (message: string) => void,
) {
  const profile = await meetingProfile();
  const { dictation } = await policies(profile);
  const transcribe = await prepareRecording(profile, dictation, signal);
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
        if ((await meetingProfile()) !== profile)
          throw Error("Dictation profile changed.");
        const text = await transcribe(blob, "webm");
        signal.throwIfAborted();
        try {
          await saveTranscript(
            "dictation",
            profile,
            dictation,
            text,
            blob,
            "Dictation · " + text.slice(0, 72),
          );
        } catch {
          warn(
            "Dictation transcribed. Couldn’t finish saving. Check the library for a recovery draft.",
          );
        }
        return text;
      }),
    };
  } catch (error) {
    release();
    throw error;
  }
}
