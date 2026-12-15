import { operation } from "./inference";
import { Buffer } from "node:buffer";
import type OpenAI from "openai";
import { OpenAIRealtimeWS } from "openai/realtime/ws";
import { meetingSampleRate } from "../contracts/meeting-audio";
import { AiFailure, type AudioSession, type Emit, speech } from "./protocol";

const bytesPerSecond = meetingSampleRate * 2;

type Turn = { text: string; complete: boolean; previous?: string | null };

function realtimeConnection(
  client: OpenAI,
  model: string,
  emit: Emit,
  onClose: () => void,
  onFailure: (error: unknown) => void,
) {
  const ws = new OpenAIRealtimeWS(
    {
      intent: "transcription",
      options: { maxPayload: 262_144, handshakeTimeout: 8000 },
    },
    client,
  );
  const started = Promise.withResolvers<undefined>();
  const turns = new Map<string, Turn>();
  const startup = setTimeout(() => {
    started.reject(new AiFailure("openai_unavailable"));
    close();
  }, 10_000);
  let ready = false;
  let closed = false;
  let buffered = 0;
  let quiet = 0;
  let outstanding = 0;
  let lastCommitted: string | null = null;
  let lastCompleted: string | null = null;
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  let drain: ReturnType<typeof Promise.withResolvers<undefined>> | undefined;

  function close() {
    closed = true;
    clearTimeout(startup);
    clearTimeout(draftTimer);
    ws.socket.terminate();
  }
  function updateDraft() {
    if (draftTimer !== undefined) return;
    draftTimer = setTimeout(() => {
      draftTimer = undefined;
      emit(
        "draft",
        [...turns.values()]
          .map(({ text }) => text)
          .filter(Boolean)
          .join("\n")
          .slice(0, 16_000),
      );
    }, 200);
  }
  function turn(id: string) {
    let current = turns.get(id);
    if (!current) {
      if (turns.size >= 32) {
        onFailure(new AiFailure("capture_delayed"));
        return;
      }
      current = { text: "", complete: false };
      turns.set(id, current);
    }
    return current;
  }
  function publishCompleted() {
    for (;;) {
      const next = [...turns].find(
        ([, item]) => item.complete && item.previous === lastCompleted,
      );
      if (!next) break;
      const [id, item] = next;
      turns.delete(id);
      lastCompleted = id;
      outstanding--;
      if (item.text) emit("transcript", item.text);
    }
    updateDraft();
    if (!outstanding) drain?.resolve(undefined);
  }

  ws.socket.once("open", () => {
    ws.send({
      type: "session.update",
      session: {
        type: "transcription",
        audio: {
          input: {
            format: { type: "audio/pcm", rate: meetingSampleRate },
            transcription: { model },
            turn_detection: null,
          },
        },
      },
    });
  });
  ws.on("session.updated", () => {
    clearTimeout(startup);
    ready = true;
    started.resolve(undefined);
  });
  ws.on("error", (error) => {
    if (closed || !error.error) return;
    const code = error.error.code;
    const failure = new AiFailure(
      code === "rate_limit_exceeded"
        ? "openai_limit"
        : code === "invalid_api_key"
          ? "openai_auth"
          : !ready
            ? "openai_model"
            : "openai_failed",
    );
    if (ready) onFailure(failure);
    else {
      started.reject(failure);
      close();
    }
  });
  ws.socket.once("unexpected-response", (_request, response) => {
    const status = response.statusCode;
    started.reject(
      new AiFailure(
        status === 401 || status === 403
          ? "openai_auth"
          : status === 429
            ? "openai_limit"
            : "openai_unavailable",
      ),
    );
    close();
  });
  ws.socket.once("close", () => {
    clearTimeout(startup);
    clearTimeout(draftTimer);
    drain?.reject(new AiFailure("openai_unavailable"));
    if (closed) return;
    closed = true;
    if (ready) onClose();
    else started.reject(new AiFailure("openai_unavailable"));
  });
  ws.on("input_audio_buffer.committed", ({ item_id, previous_item_id }) => {
    const current = turn(item_id);
    if (!current) return;
    current.previous =
      previous_item_id === undefined ? lastCommitted : previous_item_id;
    lastCommitted = item_id;
    publishCompleted();
  });
  ws.on(
    "conversation.item.input_audio_transcription.delta",
    ({ item_id, delta }) => {
      const current = turn(item_id);
      if (!current || current.complete) return;
      current.text = (current.text + (delta ?? "")).slice(0, 8000);
      updateDraft();
    },
  );
  ws.on(
    "conversation.item.input_audio_transcription.completed",
    ({ item_id, transcript }) => {
      const current = turn(item_id);
      if (!current) return;
      current.text = transcript.trim().slice(0, 8000);
      current.complete = true;
      publishCompleted();
    },
  );
  ws.on("conversation.item.input_audio_transcription.failed", () => {
    onFailure(new AiFailure("openai_failed"));
  });

  function commit() {
    if (buffered < bytesPerSecond / 10) return;
    outstanding++;
    buffered = 0;
    quiet = 0;
    ws.send({ type: "input_audio_buffer.commit" });
  }
  return {
    ready: started.promise,
    get pendingAudio() {
      return buffered > 0 || outstanding > 0;
    },
    audio(pcm: Buffer) {
      if (closed) return;
      if (ws.socket.bufferedAmount > 384_000 || outstanding >= 12)
        throw new AiFailure("capture_delayed");
      const voiced = speech(pcm);
      if (!voiced && !buffered) return;
      buffered += pcm.length;
      quiet = voiced ? 0 : quiet + pcm.length;
      ws.send({
        type: "input_audio_buffer.append",
        audio: pcm.toString("base64"),
      });
      if (quiet >= bytesPerSecond * 0.6 || buffered >= bytesPerSecond * 15)
        commit();
    },
    async finish() {
      if (closed) throw new AiFailure("openai_unavailable");
      if (buffered && buffered < bytesPerSecond / 10) {
        ws.send({
          type: "input_audio_buffer.append",
          audio: Buffer.alloc(bytesPerSecond / 10 - buffered).toString(
            "base64",
          ),
        });
        buffered = bytesPerSecond / 10;
      }
      commit();
      if (!outstanding) return;
      drain = Promise.withResolvers<undefined>();
      const timer = setTimeout(() => {
        drain?.reject(new AiFailure("openai_unavailable"));
      }, 15_000);
      try {
        await drain.promise;
      } finally {
        clearTimeout(timer);
      }
    },
    close,
  };
}

export async function realtimeSession(
  client: OpenAI,
  model: string,
  emit: Emit,
  fail: (error: unknown) => void,
): Promise<AudioSession> {
  let closed = false;
  let finishing = false;
  let lastReconnect = 0;
  let waiting: Buffer[] = [];
  let waitingBytes = 0;
  let recovering: Promise<void> | undefined;
  let connection: ReturnType<typeof realtimeConnection> = await open();

  async function open() {
    let current = client;
    if (client.apiKey === "desktop") {
      const { session } = await operation({ task: "session", model });
      if (typeof session !== "string" || closed)
        throw new AiFailure("openai_unavailable");
      current = client.withOptions({ apiKey: session });
    }
    return realtimeConnection(
      current,
      model,
      emit,
      () => {
        if (closed || finishing) return;
        if (Date.now() - lastReconnect < 30_000) {
          fail(new AiFailure("openai_unavailable"));
          return;
        }
        lastReconnect = Date.now();
        const interrupted = connection.pendingAudio;
        recovering = open()
          .then((next) => {
            connection = next;
            return next.ready;
          })
          .then(() => {
            if (closed) return;
            const buffered = waiting;
            waiting = [];
            waitingBytes = 0;
            recovering = undefined;
            if (interrupted) emit("gap");
            emit("draft", "");
            for (const pcm of buffered) connection.audio(pcm);
          })
          .catch(fail);
      },
      fail,
    );
  }
  try {
    await connection.ready;
  } catch (error) {
    connection.close();
    throw error;
  }
  return {
    audio(pcm) {
      if (closed) return;
      if (!recovering) {
        connection.audio(pcm);
        return;
      }
      waitingBytes += pcm.length;
      if (waitingBytes > bytesPerSecond * 5)
        throw new AiFailure("capture_delayed");
      waiting.push(pcm);
    },
    flush() {},
    async finish() {
      finishing = true;
      await recovering;
      if (!closed) {
        await connection.finish();
        emit("draft", "");
      }
    },
    abort() {
      closed = true;
      waiting = [];
      connection.close();
    },
  };
}
