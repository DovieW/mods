import { Buffer } from "node:buffer";
import { toFile, type default as OpenAI } from "openai";
import { operation } from "./inference";
import { chunkModel } from "../contracts/meeting";
import {
  voiceNoteFormat,
  voiceNoteFormats,
  voiceNoteFrameBytes,
  voiceNoteMaxBytes,
  voiceNoteProtocol,
} from "../contracts/voice-notes";
import { AiFailure, type nativeFrames, sendNative } from "./protocol";

export async function serveVoiceNote(
  client: OpenAI,
  request: Record<string, unknown>,
  frames: ReturnType<typeof nativeFrames>,
) {
  const { format, size } = request;
  if (
    request.protocol !== voiceNoteProtocol ||
    !voiceNoteFormat(format) ||
    typeof size !== "number" ||
    !Number.isInteger(size) ||
    size < 1 ||
    size >
      (request.action === "speech-transcribe"
        ? 25 * 1024 * 1024
        : voiceNoteMaxBytes)
  )
    throw new AiFailure("invalid_request");

  const bytes = Buffer.alloc(size);
  let offset = 0;
  sendNative({ event: "ready" });
  for (;;) {
    const next = await frames.next();
    if (next.done) return;
    const frame = next.value;
    if (frame.action === "finish" && offset === size) break;
    const { data } = frame;
    if (
      frame.action !== "audio" ||
      typeof data !== "string" ||
      !data.length ||
      data.length > (voiceNoteFrameBytes / 3) * 4 ||
      data.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
    )
      throw new AiFailure("invalid_request");
    const chunk = Buffer.from(data, "base64");
    if (!chunk.length || offset + chunk.length > size)
      throw new AiFailure("invalid_request");
    offset += chunk.copy(bytes, offset);
    sendNative({ event: "ready" });
  }
  const controller = new AbortController();
  const disconnected = frames.next().then(() => {
    controller.abort();
    return undefined;
  });
  if (request.action === "speech-transcribe") {
    const { account, model, kind } = request;
    if (
      typeof account !== "string" ||
      typeof model !== "string" ||
      typeof kind !== "string"
    )
      throw new AiFailure("invalid_request");
    const result = await Promise.race([
      disconnected,
      operation(
        {
          task: "transcribe",
          account,
          model,
          kind,
          format,
          audio: bytes.toString("base64"),
        },
        controller.signal,
      ),
    ]);
    if (!result) return;
    if (
      typeof result.text !== "string" ||
      Buffer.byteLength(result.text) > 500000
    )
      throw new AiFailure("openai_response");
    sendNative({ event: "done", text: result.text });
    return;
  }
  const file = await toFile(bytes, `voice-note.${format}`, {
    type: voiceNoteFormats[format],
  });
  const answer = await Promise.race([
    disconnected,
    client.audio.transcriptions.create(
      {
        file,
        model: chunkModel,
        response_format: "json",
      },
      { signal: controller.signal },
    ),
  ]);
  if (!answer) return;
  if (typeof answer.text !== "string") throw new AiFailure("openai_response");
  sendNative({ event: "done", text: answer.text.trim().slice(0, 16_000) });
}
