const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");

const enabledKey = "mods.websiteTime.enabled";
const visitKey = "mods.websiteTime.visit";
const clock = Date.parse("2026-12-10T12:00:00Z");

function fixture() {
  function event() {
    const listeners = new Set();
    return {
      addListener: (listener) => listeners.add(listener),
      removeListener: (listener) => listeners.delete(listener),
      emit: (...args) => listeners.forEach((listener) => listener(...args)),
    };
  }
  function storage() {
    const data = {};
    return {
      get: async (key) => ({ [key]: data[key] }),
      set: async (values) => Object.assign(data, values),
      remove: async (keys) =>
        [].concat(keys).forEach((key) => delete data[key]),
    };
  }
  let now = clock;
  let state = "active";
  let tab = {
    id: 1,
    url: "https://example.test:8443/private?k=confidential#section",
  };
  let currentWindow = { id: 1, focused: true };
  let alarms = new Map();
  let queries = 0;
  const writes = [];
  let respond = async () => ({ ok: true });
  const chrome = {
    extension: { inIncognitoContext: false },
    idle: { queryState: async () => state, onStateChanged: event() },
    storage: { local: storage(), session: storage(), onChanged: event() },
    windows: {
      WINDOW_ID_NONE: -1,
      getLastFocused: async () => currentWindow,
      onFocusChanged: event(),
    },
    tabs: {
      query: async () => {
        queries++;
        return [tab];
      },
      onActivated: event(),
      onUpdated: event(),
      onRemoved: event(),
    },
    runtime: {
      onStartup: event(),
      onInstalled: event(),
      getPlatformInfo: async () => ({ os: "linux" }),
      sendNativeMessage: async (_host, request) => {
        writes.push(request);
        return respond(request);
      },
    },
    permissions: {
      contains: async () => true,
      onAdded: event(),
      onRemoved: event(),
    },
    alarms: {
      onAlarm: event(),
      create: async (name, alarm) => alarms.set(name, alarm),
      clear: async (name) => alarms.delete(name),
    },
  };
  const context = vm.createContext({
    chrome,
    URL,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
  });
  vm.runInContext(moduleCode("src/features/website-time/public.ts"), context);
  context.registerWebsiteTime();
  return {
    chrome,
    writes,
    alarms,
    queries: () => queries,
    respond: (callback) => {
      respond = callback;
    },
    at: (millis) => {
      now = clock + millis;
    },
    tab: (value) => {
      tab = value;
    },
    window: (value) => {
      currentWindow = value;
    },
    idle: (value) => {
      state = value;
      chrome.idle.onStateChanged.emit(value);
    },
    enabled: (value) =>
      chrome.storage.onChanged.emit(
        { [enabledKey]: { newValue: value } },
        "local",
      ),
    drain: () => new Promise(setImmediate),
  };
}

test("only an opted-in profile samples and writes foreground active HTTP(S) time", async () => {
  const f = fixture();
  f.chrome.tabs.onActivated.emit({ tabId: 1, windowId: 1 });
  await f.drain();
  assert.equal(f.queries(), 0);
  assert.equal(f.alarms.size, 0);

  f.enabled(true);
  await f.drain();
  const { [visitKey]: first } = await f.chrome.storage.session.get(visitKey);
  assert.equal(first.hostname, "example.test");
  assert.deepEqual(Object.keys(first).sort(), [
    "deadline",
    "hostname",
    "started",
    "tabId",
    "windowId",
  ]);
  f.at(750);
  f.tab({ id: 1, url: "http://example.test/another-path?secret" });
  f.chrome.tabs.onUpdated.emit(
    1,
    { url: "http://example.test/another-path?secret" },
    { active: true },
  );
  await f.drain();
  assert.equal(f.writes.length, 0);

  f.at(2_500);
  f.window({ id: 1, focused: false });
  f.chrome.windows.onFocusChanged.emit(-1);
  await f.drain();
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].durationMs, 2500);
  assert.equal(f.writes[0].hostname, "example.test");
  assert.deepEqual(Object.keys(f.writes[0]).sort(), [
    "action",
    "durationMs",
    "hostname",
    "timestamp",
  ]);
  assert.equal(f.alarms.size, 0);

  for (const tab of [
    { id: 2, url: "chrome://settings/" },
    { id: 2, url: "https://secret.test/", incognito: true },
  ]) {
    f.at(3_000);
    f.window({ id: 1, focused: true });
    f.tab(tab);
    f.chrome.windows.onFocusChanged.emit(1);
    await f.drain();
    assert.equal(f.alarms.size, 0);
  }

  f.tab({ id: 1, url: "http://example.test/" });
  f.chrome.tabs.onActivated.emit({ tabId: 1, windowId: 1 });
  await f.drain();
  f.at(6_000);
  f.idle("idle");
  await f.drain();
  assert.equal(f.writes.length, 2);
  assert.equal(f.writes[1].durationMs, 3000);
  assert.equal(f.alarms.size, 0);
  f.idle("active");
  await f.drain();
  assert.equal(f.alarms.size, 1);
  f.enabled(false);
  await f.drain();
  assert.equal(f.alarms.size, 0);
  assert.equal(
    (await f.chrome.storage.session.get(visitKey))[visitKey],
    undefined,
  );
});

test("checkpoints preserve a continuous visit and discard an unverifiable gap after sleep", async () => {
  const f = fixture();
  f.enabled(true);
  await f.drain();
  f.at(61_000);
  f.chrome.alarms.onAlarm.emit({ name: "website-time-checkpoint" });
  await f.drain();
  assert.equal(f.writes[0].durationMs, 60_000);
  assert.equal(
    (await f.chrome.storage.session.get(visitKey))[visitKey].started,
    clock + 60_000,
  );
  f.at(180_000);
  f.chrome.alarms.onAlarm.emit({ name: "website-time-checkpoint" });
  await f.drain();
  assert.equal(f.writes.length, 1);
  assert.equal(
    (await f.chrome.storage.session.get(visitKey))[visitKey].started,
    clock + 180_000,
  );
});

test("checkpoints drop time after a missed Chrome blur", async () => {
  const f = fixture();
  f.enabled(true);
  await f.drain();
  f.at(3_000);
  f.window({ id: 1, focused: false });
  f.at(61_000);
  f.chrome.alarms.onAlarm.emit({ name: "website-time-checkpoint" });
  await f.drain();
  assert.deepEqual(f.writes, []);
  assert.equal(f.alarms.size, 0);
  assert.equal(
    (await f.chrome.storage.session.get(visitKey))[visitKey],
    undefined,
  );
});

test("checkpoints start a new interval if the focused host changed without a navigation event", async () => {
  const f = fixture();
  f.enabled(true);
  await f.drain();
  f.at(3_000);
  f.tab({ id: 1, url: "https://new.example.test/" });
  f.at(61_000);
  f.chrome.alarms.onAlarm.emit({ name: "website-time-checkpoint" });
  await f.drain();
  assert.deepEqual(f.writes, []);
  const { [visitKey]: visit } = await f.chrome.storage.session.get(visitKey);
  assert.equal(visit.hostname, "new.example.test");
  assert.equal(visit.started, clock + 61_000);
});

test("a delivered tab switch still writes the elapsed interval", async () => {
  const f = fixture();
  f.enabled(true);
  await f.drain();
  f.at(3_000);
  f.tab({ id: 2, url: "https://next.example.test/" });
  f.chrome.tabs.onActivated.emit({ tabId: 2, windowId: 1 });
  await f.drain();
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].hostname, "example.test");
  assert.equal(f.writes[0].durationMs, 3_000);
});

test("rapid tab switches and lock are sampled while native delivery is pending", async () => {
  const f = fixture();
  const first = Promise.withResolvers();
  f.respond(() =>
    f.writes.length === 1 ? first.promise : Promise.resolve({ ok: true }),
  );
  f.enabled(true);
  await f.drain();
  for (const [at, id, hostname] of [
    [1000, 2, "second.test"],
    [1150, 3, "third.test"],
  ]) {
    f.at(at);
    f.tab({ id, url: "https://" + hostname + "/" });
    f.chrome.tabs.onActivated.emit({ tabId: id, windowId: 1 });
    await f.drain();
    const { [visitKey]: visit } = await f.chrome.storage.session.get(visitKey);
    assert.equal(visit.hostname, hostname);
    assert.equal(visit.started, clock + at);
  }
  f.at(1350);
  f.idle("locked");
  await f.drain();
  assert.equal(
    (await f.chrome.storage.session.get(visitKey))[visitKey],
    undefined,
  );
  assert.equal(f.writes.length, 1);
  first.resolve({ ok: false, code: "activitywatch_unavailable" });
  await f.drain();
  assert.deepEqual(
    f.writes.map(({ hostname, durationMs }) => [hostname, durationMs]),
    [
      ["example.test", 1000],
      ["second.test", 150],
      ["third.test", 200],
    ],
  );
});
