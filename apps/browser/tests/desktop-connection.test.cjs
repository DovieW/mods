const assert = require("node:assert/strict");
const { test } = require("node:test");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const { moduleCode } = require("./module-harness.cjs");
const vector = require("../../../shared/test-fixtures/portable-v1.json");
const root = "src/features/ai-provider/";

function load(file, chrome = {}) {
  const realm = vm.createContext({
    chrome,
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    btoa,
    atob,
    URL,
  });
  vm.runInContext(moduleCode(root + file + ".ts"), realm);
  return realm;
}

test("Desktop, Browser and Android decrypt the same selected settings", async () => {
  const { openPreferences } = load("adapters/portable-crypto");
  const key = Uint8Array.from({ length: 32 }, (_, i) => i).buffer;
  const open = (
    value,
    now = vector.clock,
    previous = 0,
    device = vector.device_id,
  ) => openPreferences(key, device, value, now, previous);
  const record = await open(vector.envelope);
  assert.deepEqual(
    JSON.parse(JSON.stringify(record.settings)),
    vector.preferences,
  );
  for (const patch of [
    { expires_at: vector.envelope.expires_at - 3 },
    { version: 2 },
    { extra: true },
    { ciphertext: "A" + vector.envelope.ciphertext.slice(1) },
  ]) {
    await assert.rejects(open({ ...vector.envelope, ...patch }));
  }
  await assert.rejects(open(vector.envelope, vector.envelope.expires_at));
  await assert.rejects(open(vector.envelope, vector.clock, record.created_at));
  await assert.rejects(
    open(vector.envelope, vector.clock, 0, vector.route.pair_id),
  );
});

test("Shared settings exclude active permissions, secrets, custom endpoints and unknown options", () => {
  const { preferenceRecord, localSuggestions } = load("domain/portable");
  for (const value of [
    {},
    { password: "no" },
    { appearance: "dark", instructions: "no" },
    { approved: ["file"] },
    { models: { fast: "https://example.org" } },
    { models: { ocr: "groq-turbo" } },
    { favorites: ["clipboard", "clipboard"] },
    { favorites: ["keyboard"] },
    { models: { endpoint: "luna" } },
    { models: { transcription: "gpt-5-nano" } },
  ])
    assert.equal(
      preferenceRecord.safeParse({ created_at: 1, settings: value }).success,
      false,
    );
  assert.equal(
    preferenceRecord.safeParse({ created_at: 1, settings: vector.preferences })
      .success,
    true,
  );
  assert.equal(
    localSuggestions({ settings: vector.preferences })[0].id,
    "screenshot-tools",
  );
});

test("Only explicit local text access reaches the broker and no key crosses the boundary", async () => {
  const local = {};
  const calls = [];
  let allowed = true;
  const chrome = {
    extension: { inIncognitoContext: false },
    permissions: { contains: async () => allowed },
    storage: {
      local: {
        get: async () => local,
        set: async (value) => Object.assign(local, value),
        remove: async (id) => {
          delete local[id];
        },
      },
    },
    runtime: {
      sendNativeMessage: async (host, value) => {
        calls.push({ host, value });
        return { ok: true, text: "Example" };
      },
    },
  };
  const { saveTextChoice, readTextChoice, desktopText } = load(
    "adapters/desktop-text",
    chrome,
  );
  const choice = { provider: "openai", model: "luna" };
  const run = (id, signal = new AbortController().signal) =>
    desktopText(id, choice, "Explain", "source", signal);
  await assert.rejects(run("one"));
  await saveTextChoice("one", choice);
  assert.equal((await readTextChoice("one")).provider, "openai");
  await assert.rejects(run("two"));
  await assert.rejects(run("one", AbortSignal.abort()));
  allowed = false;
  await assert.rejects(run("one"));
  allowed = true;
  chrome.extension.inIncognitoContext = true;
  await assert.rejects(run("one"));
  chrome.extension.inIncognitoContext = false;
  assert.equal(await run("one"), "Example");
  await saveTextChoice("one");
  await assert.rejects(run("one"));
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    {
      host: "com.doview.browser_mods",
      value: {
        action: "mods-provider-text",
        protocol: 1,
        model: "luna",
        provider: "openai",
        text: "source",
        instructions: "Explain",
      },
    },
  ]);
});
