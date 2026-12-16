import { exit, stdin, stdout } from "node:process";
import type OpenAI from "openai";
import {
  defaultMeetingPreferences,
  meetingPreferences,
} from "../contracts/meeting";
import { meetingPcmFrame, meetingProtocol } from "../contracts/meeting-audio";
import { chunkSession } from "./chunks";
import { failureCode, openAiClient, singleRequest, transcribe } from "./client";
import { startDesktop } from "./desktop";
import {
  AiFailure,
  type AudioSession,
  type Emit,
  nativeFrames,
  readPcm,
  record,
  sendNative,
} from "./protocol";
import { realtimeSession } from "./realtime";
import { serveVoiceNote } from "./voice-note";

stdout.once("error", () => exit(1));

async function serveMeeting(
  client: OpenAI,
  request: Record<string, unknown>,
  frames: ReturnType<typeof nativeFrames>,
) {
  const legacy = request.action === "meeting-desktop" && request.protocol === 1;
  const source = legacy ? "desktop" : request.source;
  if (
    (!legacy && request.protocol !== meetingProtocol) ||
    (source !== "tab" && source !== "desktop")
  )
    throw new AiFailure("invalid_request");
  const preferences = legacy
    ? defaultMeetingPreferences
    : meetingPreferences.safeParse(request.preferences).data;
  if (!preferences) throw new AiFailure("invalid_request");

  const clean = new AbortController();
  const failure = Promise.withResolvers<unknown>();
  const interrupted: { failed: boolean; error?: unknown } = { failed: false };
  let session: AudioSession | undefined;
  let desktop: Awaited<ReturnType<typeof startDesktop>> | undefined;
  let stopping = false;
  const emit: Emit = (event, text) => {
    sendNative({ event, ...(text === undefined ? {} : { text }) });
  };
  function fail(error: unknown) {
    if (interrupted.failed) return;
    interrupted.failed = true;
    interrupted.error = error;
    failure.resolve(error);
    clean.abort();
    session?.abort();
    stdin.destroy();
  }

  try {
    session =
      preferences.mode === "chunks"
        ? chunkSession(
            preferences,
            (pcm, signal) =>
              transcribe(client, pcm, preferences.chunkModel, signal),
            emit,
            fail,
          )
        : await realtimeSession(client, preferences.realtimeModel, emit, fail);
    if (source === "desktop") {
      const audio = session;
      desktop = await startDesktop(clean.signal, (pcm) => {
        try {
          audio.audio(pcm);
        } catch (error) {
          fail(error);
        }
      });
      void desktop.done.then((stopped) => {
        if (!stopped && !stopping)
          fail(new AiFailure("desktop_audio_unavailable"));
      });
    }
    emit("started");

    for await (const command of frames) {
      if (interrupted.failed) throw interrupted.error;
      if (command.action === "audio" && source === "tab") {
        session.audio(readPcm(command.pcm, meetingPcmFrame * 2));
      } else if (command.action === "flush" && preferences.mode === "chunks") {
        desktop?.flush();
        session.flush();
      } else if (command.action === "stop") {
        stopping = true;
        const flush = command.flush !== false;
        if (!flush) session.abort();
        await desktop?.stop(flush);
        if (flush) {
          await Promise.race([
            session.finish(),
            failure.promise.then((error) => {
              throw error;
            }),
          ]);
        }
        emit("done");
        return;
      } else {
        throw new AiFailure("invalid_request");
      }
    }
    if (interrupted.failed) throw interrupted.error;
  } catch (error) {
    throw interrupted.error ?? error;
  } finally {
    clean.abort();
    session?.abort();
    await desktop?.stop(false);
  }
}

async function main() {
  const frames = nativeFrames();
  const first = await frames.next();
  if (first.done) return;
  const { apiKey, request: value } = first.value;
  const request = record(value);
  const voice =
    request.action === "voice-note" || request.action === "speech-transcribe";
  const stream =
    voice ||
    request.action === "meeting-session" ||
    request.action === "meeting-desktop";
  try {
    if (
      apiKey !== "desktop" &&
      (typeof apiKey !== "string" || !/^sk-[\w-]{17,509}$/.test(apiKey))
    )
      throw new AiFailure("key_invalid");
    const client = openAiClient(apiKey);
    if (voice) await serveVoiceNote(client, request, frames);
    else if (stream) await serveMeeting(client, request, frames);
    else sendNative(await singleRequest(client, request));
  } catch (error) {
    const code = failureCode(error);
    sendNative(stream ? { event: "error", code } : { ok: false, code });
  } finally {
    // Chrome may keep its stdin open until the helper closes the port.
    stdin.destroy();
  }
}

void main().catch(() => {
  sendNative({ ok: false, code: "invalid_request" });
  stdin.destroy();
});
