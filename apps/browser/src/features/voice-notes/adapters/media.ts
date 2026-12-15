import {
  voiceNoteFrameBytes,
  voiceNoteMaxBytes,
  type VoiceNoteFormat,
} from "../../../contracts/voice-notes";
import { voicePort } from "./sites";

export function mediaUrl(row: Element) {
  const items = row.querySelectorAll("audio");
  if (items.length !== 1) return undefined;
  const player = items[0];
  if (!(player instanceof HTMLAudioElement)) return undefined;
  const inferred =
    player.currentSrc ||
    player.getAttribute("src") ||
    player.querySelector("source[src]")?.getAttribute("src");
  return inferred ? ownAudioUrl(inferred) : undefined;
}

export function ownAudioUrl(raw: string) {
  const address = URL.parse(raw, location.href);
  if (
    address?.origin !== location.origin ||
    address.username ||
    address.password ||
    (address.protocol !== "https:" && address.protocol !== "blob:")
  )
    return undefined;
  return address.href;
}

export async function readVoiceAudio(url: string, cancel: AbortSignal) {
  const result = await fetch(url, {
    signal: AbortSignal.any([cancel, AbortSignal.timeout(12_000)]),
    credentials: "same-origin",
    redirect: "error",
  });
  if (!result.ok || !result.body)
    throw Error("The player could not load the voice note.");
  const reader = result.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let count = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      count += value.length;
      if (count > voiceNoteMaxBytes)
        throw Error("Voice notes can be up to 20 MB.");
      chunks.push(new Uint8Array(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return new Blob(chunks);
}

async function formatOf(blob: Blob): Promise<VoiceNoteFormat | undefined> {
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const text = String.fromCharCode(...bytes);
  if (text.startsWith("OggS")) return "ogg";
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WAVE") return "wav";
  if (text.startsWith("fLaC")) return "flac";
  if (text.slice(4, 8) === "ftyp") return "m4a";
  if (
    text.startsWith("ID3") ||
    (bytes[0] === 0xff &&
      (bytes[1] ?? 0) >= 0xe0 &&
      ((bytes[1] ?? 0) & 0x06) !== 0)
  )
    return "mp3";
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  )
    return "webm";
  return undefined;
}

export async function transcribeNote(file: Blob, signal: AbortSignal) {
  if (file.size > voiceNoteMaxBytes)
    throw Error("Voice notes can be up to 20 MB.");
  const format = await formatOf(file);
  if (!format)
    throw Error("Choose an OGG, M4A, MP3, WAV, WebM, or FLAC audio file.");
  signal.throwIfAborted();
  const port = chrome.runtime.connect({ name: voicePort });
  return new Promise<{ text: string; saved: boolean }>((resolve, reject) => {
    let offset = 0;
    const cancel = () => {
      finish(() => {
        reject(new DOMException("Aborted", "AbortError"));
      });
    };
    function finish(result: () => void) {
      signal.removeEventListener("abort", cancel);
      port.disconnect();
      result();
    }
    async function sendChunk() {
      const bytes = new Uint8Array(
        await file.slice(offset, offset + voiceNoteFrameBytes).arrayBuffer(),
      );
      offset += bytes.length;
      let binary = "";
      for (let index = 0; index < bytes.length; index += 8192)
        binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
      signal.throwIfAborted();
      port.postMessage({ action: "audio", data: btoa(binary) });
    }
    signal.addEventListener("abort", cancel, { once: true });
    port.onDisconnect.addListener(() => {
      finish(() => {
        reject(Error("The transcription connection closed. Try again."));
      });
    });
    port.onMessage.addListener((reply: unknown) => {
      if (!reply || typeof reply !== "object" || !("event" in reply)) return;
      if (reply.event === "ready" && offset < file.size) {
        void sendChunk().catch(() => {
          finish(() => {
            reject(Error("Couldn’t send this voice note."));
          });
        });
      } else if (
        reply.event === "done" &&
        "text" in reply &&
        typeof reply.text === "string"
      ) {
        const text = reply.text;
        finish(() => {
          resolve({ text, saved: "saved" in reply && reply.saved === true });
        });
      } else if (
        reply.event === "error" &&
        "message" in reply &&
        typeof reply.message === "string"
      ) {
        const message = reply.message;
        finish(() => {
          reject(Error(message));
        });
      }
    });
    port.postMessage({ action: "start", size: file.size, format });
  });
}
