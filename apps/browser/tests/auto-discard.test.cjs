const test = require("node:test");
const assert = require("node:assert/strict");
const { bundle } = require("./module-harness.cjs");
const { parsePolicy, planDiscard, defaults, defaultRule, discardWithMarker } =
  Function(
    bundle(
      "export * from './src/features/tabs/domain/auto-discard';export * from './src/platform/chrome/discard'",
    ) + ";return ModsTest",
  )();
const now = 90000000;
const tab = (id, patch = {}) => ({
  id,
  url: "https://a.test/" + id,
  autoDiscardable: true,
  lastAccessed: now - id * 3600000,
  windowId: 1,
  groupId: -1,
  ...patch,
});
function run(tabs, rules, extra = {}, policy = {}) {
  return planDiscard(
    {
      ...defaults,
      recent: 0,
      rules: rules.map((r) => ({ ...defaultRule, ...r })),
      ...policy,
    },
    tabs,
    {
      now,
      protectedIds: new Set(),
      groups: new Map(),
      signals: new Map(),
      cooldowns: {},
      hot: [],
      ...extra,
    },
  );
}
const picks = (plan) => plan.rows.filter((r) => r.pick).map((r) => r.tab.id);
test("memory hysteresis pauses on unavailable or stale sample", () => {
  const rule = [{ trigger: "memory", threshold: 100 }];
  for (const [memory, hot, count] of [
    [100, [], 0],
    [101, [], 1],
    [96, [0], 1],
    [95, [0], 0],
    [undefined, [0], 0],
  ])
    assert.equal(picks(run([tab(1)], rule, { memory, hot })).length, count);
});
test("a growth spike outranks an older duplicate, count cap stops at target", () => {
  const tabs = [tab(1), tab(2), tab(3, { url: tab(2).url })];
  const count = { trigger: "count", threshold: 2 };
  assert.deepEqual(picks(run(tabs, [count])), [3]);
  assert.deepEqual(
    picks(
      run(tabs, [count, { trigger: "growth", threshold: 50 }], {
        signals: new Map([[1, { growth: 55 }]]),
      }),
    ),
    [1],
  );
});
test("protect rules, cooldown, page signals and Chrome protections override every trigger", () => {
  const tabs = [
    { pinned: true },
    { audible: true },
    { highlighted: true },
    { active: true },
    { incognito: true },
    { autoDiscardable: false },
    { pendingUrl: "x" },
    { groupId: 3 },
    {},
    {},
    {},
  ].map((p, i) => tab(i + 1, p));
  assert.deepEqual(
    picks(
      run(tabs, [{ trigger: "idle" }, { trigger: "protect", group: "keep" }], {
        groups: new Map([[3, { title: "Keep me" }]]),
        cooldowns: { 9: now + 100 },
        signals: new Map([[10, { block: "Edits" }]]),
        protectedIds: new Set([11]),
      }),
    ),
    [],
  );
});
test("scope validation, subdomains, collapsed groups, minimum idle and recent windows", () => {
  assert.equal(parsePolicy({ ...defaults, batch: 0 }), undefined);
  assert.equal(
    parsePolicy({
      ...defaults,
      rules: [{ ...defaultRule, scope: "domain", source: "bad host" }],
    }),
    undefined,
  );
  const r = {
    trigger: "heap",
    threshold: 100,
    scope: "domain",
    source: "a.test",
    collapsed: true,
    idle: 1,
  };
  const tabs = [
    tab(1),
    tab(2, { groupId: 2, url: "https://sub.a.test/" }),
    tab(3, { windowId: 2, groupId: 2 }),
    tab(4, { groupId: 2, url: "https://nota.test/" }),
  ];
  assert.deepEqual(
    picks(
      run(
        tabs,
        [r],
        {
          groups: new Map([[2, { collapsed: true }]]),
          signals: new Map(tabs.map((t) => [t.id, { heap: 123 }])),
        },
        { recent: 1 },
      ),
    ),
    [2],
  );
});
test("marker rolls back if Chrome declines", async () => {
  const t = tab(1);
  const page = { title: "◌ Original" };
  const titles = [];
  const api = {
    tabs: { get: async () => t, discard: async () => undefined },
    scripting: {
      executeScript: async (opts) => {
        const result = require("node:vm").runInNewContext(
          `(${opts.func})(...args)`,
          {
            document: page,
            location: { href: t.url },
            args: opts.args,
          },
        );
        titles.push(page.title);
        return [{ result }];
      },
    },
  };
  await discardWithMarker(api, t);
  assert.deepEqual(titles, ["⏸︎ ◌ Original", "◌ Original"]);
});

test("idle timer overrides recency and cooldown but respects both domain lists and protection", () => {
  const policy = parsePolicy({
    ...defaults,
    mode: "timer",
    timer: { minutes: 60, only: ["A.test"], never: ["mail.a.test"] },
    rules: [{ ...defaultRule, trigger: "protect", title: "Draft" }],
  });
  assert.ok(policy);
  const tabs = [
    tab(1),
    tab(2, { url: "https://sub.a.test/" }),
    tab(3, { url: "https://mail.a.test./" }),
    tab(4, { url: "https://nota.test" }),
    tab(5, { title: "Draft" }),
    tab(6, { active: true }),
    tab(7, { lastAccessed: now - 3599999 }),
  ];
  assert.deepEqual(
    picks(run(tabs, [], { cooldowns: { 1: now + 500 } }, policy)),
    [2, 1],
  );
  assert.equal(parsePolicy({ ...policy, timer: undefined }), undefined);
  assert.equal(
    parsePolicy({ ...policy, timer: { ...policy.timer, only: ["bad/path"] } }),
    undefined,
  );
  assert.deepEqual(
    picks(
      run(
        [tab(1)],
        [],
        {},
        { ...policy, rules: [], timer: { minutes: 1, only: [], never: [] } },
      ),
    ),
    [1],
  );
});
