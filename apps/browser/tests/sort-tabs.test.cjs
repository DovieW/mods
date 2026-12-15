const { test } = require("node:test");
const assert = require("node:assert/strict");
const { bundle } = require("./module-harness.cjs");
const { classify, sanitize, defaults, destinations, inputs, layout } =
  new Function(
    bundle(
      "export * from './src/features/sort-tabs/domain/classify';export * from './src/features/sort-tabs/domain/layout'",
    ) + ";return ModsTest",
  )();
const row = (id, win = 1) => ({
  id,
  win,
  title: "Task",
  url: "https://example.test/a?session=abc#token",
  group: "",
  gid: -1,
  pinned: false,
  split: -1,
  pending: false,
});
test("sanitize drops credentials, secrets and private browser URLs", () => {
  assert.equal(
    sanitize({
      ...row(1),
      url: "https://me:pass@test.site/invite/hello?query#frag",
    }).url,
    "test.site/invite/…",
  );
  assert.equal(sanitize({ ...row(1), url: "chrome://history" }), null);
  assert.equal(sanitize(row(1)).url, "example.test/a");
});
test("unmatched chain revisits Luna, preserves previous assignments and leaves singletons alone", async () => {
  const items = [1, 2, 3, 4, 5].map((id) => row(id));
  const topic = (name) => ({ name, description: name, ids: [] });
  let calls = 0;
  const model = {
    discover: async (items, prior, examples) => {
      calls++;
      if (!prior.length) return [topic("A")];
      assert.deepEqual(
        items.map((t) => t.id),
        [2, 3, 4],
      );
      assert.equal(examples[0].group, "A");
      return [topic("B")];
    },
    choose: async (items, options) =>
      items.map((t) => {
        const choices = options(t).map((c) => c.value);
        assert(choices.includes("none"));
        if (choices.includes("0")) return t.id === 1 ? "0" : "none";
        return [3, 4].includes(t.id) ? String(t.id - 1) : "none";
      }),
  };
  const result = await classify(items, model);
  assert.equal(calls, 2);
  assert.deepEqual(result.assignments, { 1: 0, 2: 1, 3: 1, 4: 1, 5: -1 });
});
test("scope, grouping, context and movement are independent, with protections", () => {
  const rows = [
    row(1),
    row(2, 2),
    { ...row(3, 2), gid: 7 },
    { ...row(4), pinned: true },
    { ...row(5), split: 12 },
  ];
  for (const all of [false, true])
    for (const pooled of [false, true])
      for (const move of [false, true])
        for (const groups of [false, true])
          for (const existing of ["exclude", "keep", "regroup"]) {
            const settings = {
              ...defaults,
              all,
              pooled,
              move,
              groups,
              existing,
            };
            const items = inputs(rows, 1, settings);
            assert.equal(
              items.length,
              1 + Number(all || pooled) * (1 + Number(existing !== "exclude")),
            );
            const p = {
              settings,
              rows,
              current: 1,
              assignments: Object.fromEntries(items.map((t) => [t.id, 0])),
              topics: [{ name: "A" }],
            };
            p.destinations = destinations(p);
            const blocks = layout(p);
            assert.equal(
              blocks.flatMap((b) => b.ids).length,
              1 + Number(all) * (1 + Number(existing === "regroup")),
            );
            assert.equal(blocks.length, all && !(pooled && move) ? 2 : 1);
            if (all && pooled && move)
              assert.equal(blocks[0].win, existing === "exclude" ? 1 : 2);
          }
});
test("exclusions and optional signals are independent of regrouping", () => {
  const { references, prefix, emptyScope } = new Function(
    bundle("export * from './src/features/sort-tabs/domain/layout'") +
      ";return ModsTest",
  )();
  const rows = [{ ...row(1), gid: 0, group: "First" }, row(2, 2), row(3, 2)];
  const s = {
    ...defaults,
    all: true,
    move: true,
    existing: "regroup",
    windowHints: false,
    groupHints: false,
    names: true,
  };
  const scope = {
    ...emptyScope,
    excluded: [2, 3],
    notes: { 1: "Tutorial" },
    names: { 1: "Work" },
  };
  const [t] = references(inputs(rows, 1, s, scope), s);
  assert.equal(t.win, 0);
  assert.equal(t.windowName, "Work");
  assert.equal(t.note, "Tutorial");
  assert.equal(t.group, "");
  assert.equal(t.groupId, undefined);
  const p = {
    rows,
    settings: s,
    scope,
    assignments: { 1: 0, 2: 0, 3: 0 },
    topics: [{ name: "Software Architecture" }],
    current: 1,
  };
  p.destinations = destinations(p);
  assert.deepEqual(layout(p), [{ win: 1, topic: 0, ids: [1] }]);
  assert.equal(prefix(p.topics[0].name, "Short"), "[SA] ");
  assert.equal(prefix("Topic", "Full"), "[Topic] ");
});
test("missing titles abstain until a note supplies context", async () => {
  const blank = { ...row(1), title: "" };
  const model = {
    discover: async () => [{ name: "Music", description: "Albums" }],
    choose: async () => ["0"],
  };
  assert.equal((await classify([blank], model)).assignments[1], -1);
  assert.equal(
    (await classify([{ ...blank, note: "Music" }], model)).assignments[1],
    0,
  );
});
test("rubric penalizes merging unrelated tasks and abstention", async () => {
  const { grade } = await import("../evals/sort-tabs/grade.mjs");
  const rubric = {
    families: [[1, 2]],
    holdout: [[3, 4]],
    abstain: [5],
    separate: [[1], [3]],
  };
  const score = (assignments) =>
    grade(
      rubric,
      { assignments, topics: [{}, {}] },
      [1, 2, 3, 4, 5].map((id) => row(id)),
    );
  assert.equal(score({ 1: 0, 2: 0, 3: 1, 4: 1 }).dev, 100);
  assert.equal(score({ 1: 0, 2: 0, 3: 0, 4: 0 }).dev, 50);
  assert.equal(score({ 1: -1, 2: -1, 3: 1, 4: 1 }).dev, 0);
});

test("window labels prioritize distinct pinned sites and never display paths or query strings", () => {
  const { windowLabels } = new Function(
    bundle("export * from './src/features/sort-tabs/ui/window-labels'") +
      ";return ModsTest",
  )();
  const pin = (win, host) => ({
    ...row(1, win),
    pinned: true,
    url: "https://" + host + "/private?secret",
  });
  const labels = windowLabels(
    [
      pin(1, "shared.test"),
      pin(1, "shared.test"),
      pin(2, "shared.test"),
      pin(1, "one.test"),
      pin(1, "two.test"),
      pin(1, "three.test"),
      { ...row(2, 3), active: true },
    ],
    1,
    { 1: "Research" },
  );
  assert.equal(
    labels.description(1),
    "Window 1 (current) · Research · Pinned · one.test, two.test, three.test +1",
  );
  assert.equal(labels.description(3), "Window 3 · example.test");
});

test("group exceptions add analysis context without exposing other groups or allowing regrouping", () => {
  const rows = [
    { ...row(1), gid: 12 },
    { ...row(2), gid: 14 },
    { ...row(3), gid: 12 },
    row(4),
  ];
  const scope = {
    includedGroups: [12],
    excluded: [3],
    notes: {},
    names: {},
    context: "",
  };
  const settings = { ...defaults, existing: "exclude" };
  assert.deepEqual(
    inputs(rows, 1, settings, scope).map((t) => t.id),
    [1, 4],
  );
  assert.deepEqual(
    layout({
      rows,
      settings,
      scope,
      current: 1,
      assignments: { 1: 0, 4: 0 },
      destinations: {},
    }).flatMap((b) => b.ids),
    [4],
  );
});
