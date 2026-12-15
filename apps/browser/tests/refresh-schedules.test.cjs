const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");

function fixture() {
  let now = 1_000_000;
  let next;
  let reloads = 0;
  const tab = {
    id: 5,
    windowId: 1,
    url: "https://fixture.test/source",
    status: "complete",
    incognito: false,
    discarded: false,
  };
  const storage = {};
  const program = vm.createContext({
    URL,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
  });
  vm.runInContext(
    moduleCode("src/features/tabs/adapters/refresh-schedules.ts"),
    program,
  );
  const api = {
    storage: {
      session: {
        get: async (key) => ({ [key]: storage[key] }),
        set: async (value) => Object.assign(storage, structuredClone(value)),
        remove: async (key) => delete storage[key],
      },
    },
    windows: { get: async () => ({ type: "normal", incognito: false }) },
    tabs: {
      get: async () => ({ ...tab }),
    },
    alarms: {
      get: async () =>
        next === undefined ? undefined : { scheduledTime: next },
      create: async (_name, options) => {
        next = options.when;
      },
      clear: async () => {
        next = undefined;
      },
    },
  };
  const loads = {
    reload: async () => {
      reloads++;
    },
    cancelScheduled: async () => {},
  };
  return {
    start: () => program.createRefreshSchedules(api, loads),
    tab,
    later: (ms) => {
      now += ms;
    },
    now: () => now,
    next: () => next,
    reloads: () => reloads,
  };
}

test("a resumed refresh schedule skips missed intervals and reloads at most once", async () => {
  const mods = fixture();
  await mods.start().start(mods.tab, 30);
  assert.equal(mods.next(), mods.now() + 30_000);
  mods.later(300_000);
  const resumed = mods.start();
  await resumed.tick();
  assert.equal(mods.reloads(), 1);
  assert.equal(mods.next(), mods.now() + 30_000);
  await mods.start().tick();
  assert.equal(mods.reloads(), 1);
});

test("a refresh schedule never reloads a discarded tab or a different address", async () => {
  const mods = fixture();
  const jobs = mods.start();
  await jobs.start(mods.tab, 30);
  mods.later(30_000);
  mods.tab.discarded = true;
  await jobs.tick();
  assert.equal(mods.reloads(), 0);
  assert.equal((await jobs.list()).length, 1);
  mods.tab.discarded = false;
  mods.tab.url = "https://fixture.test/new-address";
  mods.later(30_000);
  await jobs.tick();
  assert.equal(mods.reloads(), 0);
  assert.equal((await jobs.list()).length, 0);
  assert.equal(mods.next(), undefined);
});
