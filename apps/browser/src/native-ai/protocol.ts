import { Buffer } from "node:buffer";
import { stdin, stdout } from "node:process";
import { meetingSampleRate } from "../contracts/meeting-audio";

const frameLimit = 1_048_576;

export class AiFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export type Emit = (
  event: "started" | "transcript" | "draft" | "gap" | "done",
  text?: string,
) => void;
export type AudioSession = {
  audio: (pcm: Buffer) => void;
  flush: () => void;
  finish: () => Promise<void>;
  abort: () => void;
};

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AiFailure("invalid_request");
  return value as Record<string, unknown>;
}

export function readPcm(value: unknown, maxBytes: number) {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > 4 * Math.ceil(maxBytes / 3) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  )
    throw new AiFailure("invalid_request");
  const pcm = Buffer.from(value, "base64");
  if (!pcm.length || pcm.length > maxBytes || pcm.length % 2)
    throw new AiFailure("invalid_request");
  return pcm;
}

export async function* nativeFrames() {
  let received: Buffer = Buffer.alloc(0);
  for await (const incoming of stdin as AsyncIterable<Buffer>) {
    received = received.length ? Buffer.concat([received, incoming]) : incoming;
    while (received.length >= 4) {
      const size = received.readUInt32LE(0);
      if (!size || size > frameLimit) throw new AiFailure("invalid_request");
      const end = size + 4;
      if (received.length < end) break;
      const payload: unknown = JSON.parse(received.toString("utf8", 4, end));
      received = received.subarray(end);
      yield record(payload);
    }
  }
}

export function sendNative(payload: object) {
  const data = Buffer.from(JSON.stringify(payload));
  if (data.length > frameLimit || stdout.writableLength > frameLimit)
    throw new AiFailure("capture_delayed");
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(data.length);
  stdout.write(Buffer.concat([header, data]));
}

export function speech(pcm: Buffer) {
  let energy = 0;
  for (let index = 0; index < pcm.length; index += 2)
    energy += pcm.readInt16LE(index) ** 2;
  return pcm.length > 0 && energy / (pcm.length / 2) > 350;
}

export function pcmWave(pcm: Buffer, rate = meetingSampleRate) {
  const size = Math.max(pcm.length, rate / 2);
  const wave = Buffer.alloc(44 + size);
  wave.write("RIFF", 0);
  wave.writeUInt32LE(size + 36, 4);
  wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(rate, 24);
  wave.writeUInt32LE(rate * 2, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write("data", 36);
  wave.writeUInt32LE(size, 40);
  pcm.copy(wave, 44);
  return wave;
}
