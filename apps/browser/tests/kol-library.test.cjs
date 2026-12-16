const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { bundle } = require("./module-harness.cjs");
const api = new Function(
  bundle('export * from "./src/features/meeting/adapters/kol"') +
    ";return ModsTest",
)();
const program = process.env.KOL_LIBRARY_TEST_BIN;
test(
  "Browser and Kol share revisions and verified attachments, scoped by installation",
  { skip: !program },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "kol-consumer-"));
    const env = { ...process.env, TRANSCRIBE_STATE_DIR: root };
    const children = [];
    t.after(async () => {
      await Promise.all(children);
      rmSync(root, { recursive: true, force: true });
    });
    global.chrome = {
      permissions: { contains: async () => true },
      runtime: {
        connectNative(name) {
          assert.equal(name, "app.kol.meetings");
          const p = spawn(program, ["meetings", "library"], {
            env,
            stdio: ["pipe", "pipe", "inherit"],
          });
          let current = Buffer.alloc(0),
            onMessage,
            onDisconnect;
          children.push(
            new Promise((resolve) =>
              p.once("exit", (code) => {
                onDisconnect?.();
                resolve(code);
              }),
            ),
          );
          p.stdout.on("data", (chunk) => {
            current = Buffer.concat([current, chunk]);
            while (current.length >= 4) {
              const n = current.readUInt32LE();
              if (current.length < 4 + n) return;
              onMessage(JSON.parse(current.toString("utf8", 4, 4 + n)));
              current = current.subarray(4 + n);
            }
          });
          return {
            onMessage: { addListener: (f) => (onMessage = f) },
            onDisconnect: { addListener: (f) => (onDisconnect = f) },
            disconnect() {
              p.stdin.end();
            },
            postMessage(value) {
              const bytes = Buffer.from(JSON.stringify(value));
              const prefix = Buffer.alloc(4);
              prefix.writeUInt32LE(bytes.length);
              p.stdin.write(Buffer.concat([prefix, bytes]));
            },
          };
        },
      },
    };
    const scope = "a".repeat(64),
      id = crypto.randomUUID(),
      profile = "fixture";
    const record = {
      id,
      profile,
      title: "Shared",
      started: 1,
      ended: 2,
      count: 2,
      archived: false,
      groups: [],
      destination: "kol",
    };
    const audio = new Blob([Buffer.alloc(350000, 5)], { type: "audio/webm" });
    const parts = [
      { meeting: id, seq: 1, kind: "speech", at: 0, text: "First" },
      {
        meeting: id,
        seq: 2,
        kind: "audio",
        at: 0,
        text: "Original",
        file: crypto.randomUUID(),
        size: audio.size,
      },
    ];
    const connect = (run) => api.connectLibrary(scope, run);
    const local = (action) =>
      JSON.parse(
        execFileSync(program, ["meetings", "records"], {
          env,
          input: JSON.stringify(action),
        }),
      );
    assert.equal(
      await connect((send) =>
        api.store(send, { record, parts }, async () => audio),
      ),
      1,
    );
    assert.equal(
      (await connect((send) => api.listRemote(send, profile)))[0].title,
      "Shared",
    );
    const doc = await connect((send) => api.fetchDoc(send, id, profile));
    assert.equal(doc.record.revision, 1);
    const read = await connect((send) => api.fetchFile(send, id, parts[1]));
    assert.deepEqual(
      Buffer.from(await read.arrayBuffer()),
      Buffer.from(await audio.arrayBuffer()),
    );
    assert.deepEqual(
      await api.connectLibrary("b".repeat(64), (send) =>
        api.listRemote(send, profile),
      ),
      [],
    );
    const edit = local({
      action: "edit",
      scope,
      id,
      revision: 1,
      title: "Changed in Kol",
      seq: 1,
      text: "Corrected",
    });
    assert.equal(edit.revision, 2);
    const result = await connect((send) =>
      send({ action: "search", offset: 0, query: "correctED" }),
    );
    assert.deepEqual(result.matches, [{ seq: 1, id, text: "Corrected" }]);
    await assert.rejects(
      connect((send) => api.store(send, doc)),
      /changed/,
    );
    const newer = await connect((send) => api.fetchDoc(send, id, profile));
    assert.equal(newer.parts[0].text, "Corrected");
    newer.record.archived = true;
    await connect((send) => api.store(send, newer));
    assert.equal(local({ action: "get", scope, id }).record.archived, true);
    await connect((send) => send({ action: "delete", id, revision: 3 }));
    assert.deepEqual(local({ action: "list" }), []);
  },
);

test("Shared preferences preserve opt-outs, separate profiles and refuse missing accounts", async () => {
  const api = new Function(
    bundle('export * from "./src/features/meeting/adapters/policy"') +
      ";return ModsTest",
  )();
  const values = {};
  const route = {
    kind: "groq",
    model: "whisper-large-v3",
    name: "Test",
    account: "groq",
  };
  let choices = [route];
  global.chrome = {
    storage: {
      local: {
        get: async (k) => ({ [k]: values[k] }),
        set: async (change) => Object.assign(values, structuredClone(change)),
      },
    },
    permissions: { request: async () => true, contains: async () => true },
    runtime: {
      sendNativeMessage: async () => ({
        ok: true,
        choices,
        default: choices[0] ?? null,
      }),
    },
  };
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: (_, fn) => fn() },
  });
  const p = await api.policies("first");
  assert.equal(p.dictation.audio, true);
  assert.equal(p.voice.audio, false);
  assert.equal(p.meeting.audio, false);
  assert.equal(p.file.audio, false);
  await api.configure("first", "voice", { ...p.voice, save: false });
  const next = await api.useDesktop("first", route);
  assert.equal(next.voice.save, false);
  assert.equal(next.dictation.audio, true);
  for (const kind of Object.keys(api.workflows))
    assert.deepEqual(next[kind].route, route);
  assert.equal((await api.policies("second")).dictation.route, undefined);
  choices = [{ ...route, kind: "deepgram", account: "dg", model: "nova-3" }];
  await assert.rejects(api.useDesktop("first", route));
  const live = await api.useDesktop("first", choices[0]);
  assert.equal(live.meeting.route.model, "nova-3");
  assert.deepEqual(live.file.route, route);
  await assert.rejects(api.useKol("first"));
  assert.equal((await api.policies("first")).meeting.destination, "local");
});
