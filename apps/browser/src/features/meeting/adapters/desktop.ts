import { aiHost, aiRequest } from "../../../platform/chrome/ai-helper";
import {
  voiceNoteFrameBytes,
  type VoiceNoteFormat,
} from "../../../contracts/voice-notes";
import * as z from "zod/mini";

export const routeSchema = z.object({
  name: z.string(),
  account: z.string(),
  kind: z.literal(["openai", "groq", "assemblyai", "deepgram", "elevenlabs"]),
  model: z.string(),
});
export type Route = z.infer<typeof routeSchema>;
export const batchRoute = (route: Route) =>
  ["groq", "openai"].includes(route.kind);
async function desktopStatus() {
  return z
    .object({ choices: z.array(routeSchema), default: z.nullable(routeSchema) })
    .parse(await aiRequest({ action: "mods-speech-status", protocol: 1 }));
}
export async function verifyRoute(route: Route) {
  const status = await desktopStatus();
  const found = status.choices.find(
    (r) =>
      r.account === route.account &&
      r.model === route.model &&
      r.kind === route.kind,
  );
  if (!found)
    throw Error(
      "Review your saved Desktop Mods account and transcription grant.",
    );
  return found;
}
export async function desktopSession(route: Route) {
  const result = await aiRequest({
    action: "mods-speech-session",
    protocol: 1,
    ...route,
  });
  if (!("session" in result) || typeof result.session !== "string")
    throw Error("Unable to open a speech session.");
  return result.session;
}
export async function desktopBatch(
  route: Route,
  blob: Blob,
  format: VoiceNoteFormat,
  signal: AbortSignal,
) {
  if (!blob.size || blob.size > 25 * 1024 * 1024)
    throw Error("Select a recording up to 25 MB.");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  const port = chrome.runtime.connectNative(aiHost);
  const result = Promise.withResolvers<string>();
  let offset = 0;
  const stop = () => {
    result.reject(
      Error("No confirmed result from Desktop Mods. Check before retrying."),
    );
  };
  const timer = setTimeout(stop, 90000);
  signal.addEventListener("abort", stop, { once: true });
  port.onDisconnect.addListener(() => {
    if (chrome.runtime.lastError)
      result.reject(Error("Desktop Mods unavailable."));
    else stop();
  });
  port.onMessage.addListener((message: { event?: string; text?: string }) => {
    if (message.event === "done" && typeof message.text === "string") {
      result.resolve(message.text.trim());
      return;
    }
    if (message.event !== "ready") {
      stop();
      return;
    }
    if (offset === bytes.length) {
      port.postMessage({ action: "finish" });
      return;
    }
    const end = Math.min(bytes.length, offset + voiceNoteFrameBytes);
    let raw = "";
    for (let i = offset; i < end; i += 8192)
      raw += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, end)));
    offset = end;
    port.postMessage({ action: "audio", data: btoa(raw) });
  });
  try {
    port.postMessage({
      action: "speech-transcribe",
      protocol: 1,
      ...route,
      format,
      size: bytes.length,
    });
    return await result.promise;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    bytes.fill(0);
    port.disconnect();
  }
}

export async function requestDesktopStatus() {
  if (!(await chrome.permissions.request({ permissions: ["nativeMessaging"] })))
    throw Error("Allow Desktop Mods to load approved accounts.");
  return desktopStatus();
}
