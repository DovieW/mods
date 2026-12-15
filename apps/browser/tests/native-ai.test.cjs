const assert = require("node:assert/strict");
const { once } = require("node:events");
const { resolve } = require("node:path");
const test = require("node:test");
const { buildSync } = require("esbuild");
const { WebSocketServer } = require("ws");
const OpenAI = require("openai").default;

const code = buildSync({
  stdin: {
    resolveDir: resolve(__dirname, ".."),
    contents: [
      "export * from './src/native-ai/chunks';",
      "export * from './src/native-ai/client';",
      "export * from './src/native-ai/realtime';",
      "export * from './src/contracts/meeting';",
    ].join("\n"),
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  write: false,
}).outputFiles[0].text;
const bundle = { exports: {} };
new Function("module", "exports", "require", code)(
  bundle,
  bundle.exports,
  require,
);
const {
  chunkSession,
  defaultMeetingPreferences,
  realtimeSession,
  singleRequest,
} = bundle.exports;

test("forced chunks queue during upload, retain only the configured overlap, and preserve order on stop", async () => {
  const first = Promise.withResolvers();
  const errors = [];
  const requests = [];
  const results = [];
  const session = chunkSession(
    { ...defaultMeetingPreferences, chunkSeconds: 2, overlapSeconds: 0.5 },
    async (pcm) => {
      requests.push(pcm);
      return requests.length === 1
        ? first.promise
        : "Ship on Friday and send the notes.";
    },
    (_event, text) => results.push(text),
    (failure) => errors.push(failure),
  );
  session.audio(Buffer.alloc(96_000, 16));
  session.audio(Buffer.alloc(24_000, 24));
  session.flush();
  session.flush();
  await Promise.resolve();
  assert.deepEqual(
    requests.map(({ length }) => length),
    [96_000],
  );
  first.resolve("The team agreed to ship on Friday.");
  await session.finish();
  assert.deepEqual(
    requests.map(({ length }) => length),
    [96_000, 48_000],
  );
  assert.ok(requests[1].subarray(0, 24_000).every((byte) => byte === 16));
  assert.ok(requests[1].subarray(24_000).every((byte) => byte === 24));
  assert.deepEqual(results, [
    "The team agreed to ship on Friday.",
    "and send the notes.",
  ]);
  assert.deepEqual(errors, []);
});

test("SDK keeps the Responses schema and sends the legacy one-shot audio as WAV", async () => {
  const paths = [];
  const client = new OpenAI({
    apiKey: "sk-test-native-request-0000001",
    maxRetries: 0,
    fetch: async (url, init) => {
      const request = new Request(url, init);
      if (request.url.startsWith("data:")) return fetch(request);
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path.endsWith("responses")) {
        const body = await request.json();
        assert.equal(body.model, "gpt-6.1-terra");
        assert.equal(body.text.format.name, "theme_selection");
        assert.equal(body.store, false);
        return Response.json({
          object: "response",
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: '{"index": 2}' }],
            },
          ],
        });
      }
      const body = await request.formData();
      assert.equal(body.get("model"), "gpt-transcribe");
      const bytes = Buffer.from(await body.get("file").arrayBuffer());
      assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
      assert.equal(bytes.readUInt32LE(24), 16_000);
      return Response.json({ text: "A short transcription." });
    },
  });
  assert.deepEqual(
    await singleRequest(client, {
      action: "theme-choice",
      controls: ["Theme", "Dark"],
    }),
    { ok: true, index: 2 },
  );
  assert.deepEqual(
    await singleRequest(client, {
      action: "meeting-transcribe",
      pcm: Buffer.alloc(16_000, 20).toString("base64"),
    }),
    { ok: true, text: "A short transcription." },
  );
  assert.deepEqual(paths, ["/v1/responses", "/v1/audio/transcriptions"]);
});

test(
  "Realtime drains and publishes out-of-order completions in audio order",
  { timeout: 8000 },
  async () => {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(server, "listening");
    const logs = [];
    const errors = [];
    server.on("connection", (socket, request) => {
      assert.match(request.url, /intent=transcription/);
      const send = (event) => socket.send(JSON.stringify(event));
      let count = 0;
      socket.on("message", (raw) => {
        const event = JSON.parse(raw.toString());
        if (event.type === "session.update") {
          assert.equal(event.session.type, "transcription");
          assert.equal(event.session.audio.input.format.rate, 24_000);
          assert.equal(
            event.session.audio.input.transcription.model,
            "gpt-live-transcribe",
          );
          send({ type: "session.updated", session: event.session });
        } else if (event.type === "input_audio_buffer.commit") {
          const item = ++count;
          send({
            type: "input_audio_buffer.committed",
            item_id: "item-" + item,
            previous_item_id: item === 1 ? null : "item-1",
          });
          if (item === 2) {
            send({
              type: "conversation.item.input_audio_transcription.completed",
              item_id: "item-2",
              transcript: "Second turn.",
            });
            send({
              type: "conversation.item.input_audio_transcription.completed",
              item_id: "item-1",
              transcript: "First turn.",
            });
          }
        }
      });
    });
    const session = await realtimeSession(
      new OpenAI({
        apiKey: "sk-test-native-request-0000001",
        baseURL: `ws://127.0.0.1:${server.address().port}/v1`,
      }),
      "gpt-live-transcribe",
      (event, text) => logs.push([event, text]),
      (error) => errors.push(error),
    );
    try {
      session.audio(Buffer.alloc(9600, 16));
      for (let index = 0; index < 3; index++) session.audio(Buffer.alloc(9600));
      session.audio(Buffer.alloc(9600, 24));
      await session.finish();
      assert.deepEqual(
        logs.filter(([event]) => event === "transcript"),
        [
          ["transcript", "First turn."],
          ["transcript", "Second turn."],
        ],
      );
      assert.deepEqual(errors, []);
    } finally {
      session.abort();
      server.close();
    }
  },
);

test(
  "Realtime reconnects with new audio and marks the interrupted turn",
  { timeout: 8000 },
  async () => {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(server, "listening");
    const recovered = Promise.withResolvers();
    const errors = [];
    const log = [];
    let connections = 0;
    server.on("connection", (socket) => {
      const generation = ++connections;
      const send = (event) => socket.send(JSON.stringify(event));
      socket.on("message", (raw) => {
        const event = JSON.parse(raw.toString());
        if (event.type === "session.update") {
          send({ type: "session.updated", session: event.session });
        } else if (event.type === "input_audio_buffer.append") {
          const audio = Buffer.from(event.audio, "base64");
          log.push(["audio", generation, audio[0], audio.length]);
          if (generation === 1) socket.terminate();
        } else if (event.type === "input_audio_buffer.commit") {
          send({
            type: "input_audio_buffer.committed",
            item_id: "fresh",
            previous_item_id: null,
          });
          send({
            type: "conversation.item.input_audio_transcription.completed",
            item_id: "fresh",
            transcript: "New audio.",
          });
        }
      });
    });
    let session;
    try {
      session = await realtimeSession(
        new OpenAI({
          apiKey: "sk-test-native-request-0000001",
          baseURL: `ws://127.0.0.1:${server.address().port}/v1`,
        }),
        "gpt-live-transcribe",
        (event, text) => {
          log.push([event, text]);
          if (event === "gap") recovered.resolve();
        },
        (error) => {
          errors.push(error);
          recovered.reject(error);
        },
      );
      const oldAudio = Buffer.alloc(9600, 10);
      session.audio(oldAudio);
      await recovered.promise;
      const newAudio = Buffer.alloc(9600, 20);
      session.audio(newAudio);
      await session.finish();
      assert.deepEqual(
        log.filter(([event]) => event === "audio"),
        [
          ["audio", 1, 10, 9600],
          ["audio", 2, 20, 9600],
        ],
      );
      assert.deepEqual(
        log.filter(([event]) => event === "transcript"),
        [["transcript", "New audio."]],
      );
      assert.deepEqual(errors, []);
    } finally {
      session?.abort();
      for (const socket of server.clients) socket.terminate();
      server.close();
    }
  },
);
