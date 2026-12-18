const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");
const context = vm.createContext({ URL });
vm.runInContext(
  moduleCode("src/features/chatgpt-history/domain/library.ts"),
  context,
);
const { address, observe, search, index } = context;
test("ChatGPT identity, title history and membership survive repeat observations", () => {
  for (const url of [
    "https://example.org/c/one",
    "https://name@chatgpt.com/c/a",
    "/share/abc",
    "/c/one/other",
    "/g/custom/project",
    "javascript:alert(1)",
  ])
    assert.equal(address(url), undefined);
  const first = observe(
    address("/g/g-p-work/c/one?q=private#secret"),
    "Annual taxes",
    1,
    false,
  );
  assert.equal(first.url, "https://chatgpt.com/g/g-p-work/c/one");
  const second = observe(address("/c/one"), "New plan", 2, true, first);
  assert.equal(second.project, first.project);
  const moved = observe(address("/g/g-p-home/c/one"), "New plan", 3, false, {
    ...second,
    pin: true,
    folder: "Receipts",
  });
  assert.equal(moved.project, "p:g-p-home");
  assert.equal(moved.opened, 2);
  assert.equal(moved.visits, 1);
  assert.equal(moved.first, 1);
  assert.equal(moved.seen, 3);
  assert(moved.pin);
  const rows = index([
    moved,
    observe(address("/g/g-p-home/project"), "Planning", 1, false),
  ]);
  for (const q of ['"annual taxes"', "receipts planning", "taxs", "new plan"])
    assert.equal(search(rows, q)[0].item.id, "c:one");
  assert.equal(search(rows, '"taxs"').length, 0);
  assert.equal(search(rows, "irs", true)[0].item.id, "c:one");
  const project = "g-p-" + "a".repeat(32);
  assert.equal(
    address("/g/" + project + "-earlier/project").id,
    address("/g/" + project + "-later/project").id,
  );
});
test("related search learns repeated title associations", () => {
  const rows = index(
    [
      "Sourdough starter",
      "Sourdough flour",
      "Sourdough bread",
      "Bread recipe",
      "Sourdough bread starter",
      "Sourdough bread guide",
    ].map((v, i) => observe(address("/c/" + i), v, 1, false)),
  );
  assert.equal(search(rows, "sourdough").length, 5);
  assert.equal(search(rows, "sourdough", true).length, 6);
  assert.equal(search(rows, '"sourdough"', true).length, 5);
});
test("title library size probes", () => {
  for (const size of [10000, 50000]) {
    const entries = Array.from({ length: size }, (_, i) =>
      observe(address("/c/" + i), "Planning project review " + i, i, true),
    );
    const start = performance.now();
    const rows = index(entries);
    const ready = performance.now();
    assert.equal(search(rows, "review 7942")[0].item.id, "c:7942");
    const exact = performance.now();
    assert.equal(search(rows, "unrelated").length, 0);
    console.log(
      size,
      "index, query and miss (ms)",
      [ready - start, exact - ready, performance.now() - exact].map(Math.round),
    );
  }
});
