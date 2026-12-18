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

for (const module of ["providers", "views", "organization", "collector"]) {
  vm.runInContext(
    moduleCode("src/features/chatgpt-history/domain/" + module + ".ts"),
    context,
  );
}
const {
  filterRows,
  fresh,
  tabState,
  disposition,
  session,
  sessionKey,
  siteOf,
  displayTitle,
  validProject,
  curated,
  packet,
  packetSchema,
  editEntry,
  integrate,
} = context;
test("Provider links are canonical, distinct and limited to private chat and project routes", () => {
  const chats = [
    ["https://chatgpt.com/c/same", "c:same", "chatgpt"],
    ["https://gemini.google.com/u/1/app/same", "c:gemini:same", "gemini"],
    ["https://claude.ai/chat/same", "c:claude:same", "claude"],
    ["https://grok.com/c/same", "c:grok:same", "grok"],
    ["https://claude.ai/project/same", "p:claude:same", "claude"],
    ["https://grok.com/projects/same", "p:grok:same", "grok"],
  ];
  for (const [url, id, site] of chats) {
    const link = address(url + "/?account=123#private");
    assert.equal(link.id, id);
    assert.equal(link.url, url);
    assert.equal(siteOf(id), site);
  }
  for (const url of [
    "http://claude.ai/chat/a",
    "https://grok.com.evil.example/c/aaa",
    "https://claude.ai/share/aaa",
    "https://claude.ai/chat/new",
    "https://gemini.google.com/app",
    "https://gemini.google.com/apps/one",
    "https://gemini.google.com/u/name/app/a",
    "https://grok.com/c/a/b",
    "https://chatgpt.com@evil.example/c/b",
    "https://grok.com/c/id%2Fpart",
    "https://claude.ai/project/new",
  ])
    assert.equal(address(url), undefined, url);
  assert.equal(displayTitle("My notes — Claude"), "My notes");
  assert.equal(displayTitle("Google Gemini"), "");
  assert.equal(validProject("c:grok:one", "p:claude:one"), "");
  assert.equal(validProject("c:grok:one", "p:grok:work"), "p:grok:work");
  assert(!session(sessionKey("personal", [], true)));
  assert.equal(
    session(sessionKey("a", ["chatgpt", "claude"], false)).key,
    false,
  );
});
test("Search, archive, recency and open state distinguish duplicate tabs and windows", () => {
  const a = {
    ...observe(address("/c/a"), "Résumé", 10, true),
    custom: "Biography",
    note: "marketing copy",
    closed: 100,
  };
  const b = {
    ...observe(address("https://claude.ai/chat/b"), "Review", 50, true),
    closed: 70,
  };
  const c = { ...observe(address("/c/c"), "Cook", 5, false), archived: true };
  const d = { ...observe(address("/c/d"), "Pinned", 1, false), pin: true };
  const rows = index([a, b, c, d]);
  const tabs = new Map([
    [
      "c:claude:b",
      [
        { windowId: 1, active: false },
        { windowId: 2, active: true },
      ],
    ],
  ]);
  const run = (view) => filterRows(rows, { ...fresh, ...view }, tabs, 1, 150);
  assert.equal(run({}).pinned[0].item.id, d.id);
  assert.equal(run({}).ordinary[0].item.id, b.id);
  assert.equal(run({ sort: "closed" }).ordinary[0].item.id, a.id);
  for (const q of ["resume", "biography", "marketing"])
    assert.equal(run({ query: q }).ordinary[0].item.id, a.id);
  for (const group of ["here", "open", "elsewhere", "duplicates"])
    assert.equal(run({ group }).ordinary[0].item.id, b.id);
  assert.equal(run({ group: "closed" }).ordinary.length, 1);
  assert.equal(run({ group: "archived" }).ordinary[0].item.id, c.id);
  assert.equal(run({ site: "chatgpt" }).ordinary.length, 1);
  assert.equal(tabState(tabs.get(b.id), 1), "here");
  assert.equal(tabState(tabs.get(b.id), 2), "current");
  assert.equal(tabState(tabs.get(b.id), 3), "elsewhere");
  assert.equal(tabState([], 1), "none");
  assert.equal(disposition({}), "current");
  assert.equal(disposition({ metaKey: true }), "adjacent");
  assert.equal(disposition({ ctrlKey: true, shiftKey: true }), "end");
  assert.equal(disposition({ shiftKey: true }), "window");
});
test("Organization packets exclude passive fields and merge removals without erasing local history", () => {
  const link = address(
    "https://gemini.google.com/u/2/app/neon?authuser=private",
  );
  const entry = {
    ...observe(link, "Work", 40, true),
    account: "private",
    aliases: ["Previous"],
    closed: 100,
  };
  assert(!curated(entry));
  assert.equal(packet(entry).entry, null);
  for (const patch of [
    { pin: true },
    { folder: "Work" },
    { custom: "Title" },
    { note: "Notes" },
    { archived: true },
  ])
    assert(curated(editEntry(entry, patch, 150)));
  const marked = editEntry(
    entry,
    { pin: true, custom: "Plan", note: "Ideas", folder: "Office" },
    155,
  );
  const remote = packetSchema.parse(packet(marked));
  assert.equal(remote.entry.url, "https://gemini.google.com/app/neon");
  assert.doesNotMatch(
    JSON.stringify(remote),
    /private|Previous|visits|account|closed|opened|aliases|seen/,
  );
  assert(
    !packetSchema.safeParse({
      ...remote,
      entry: { ...remote.entry, account: "not allowed" },
    }).success,
  );
  const freshCopy = integrate(undefined, remote, 200);
  assert.equal(freshCopy.note, "Ideas");
  assert.equal(freshCopy.visits, 0);
  const local = integrate(entry, remote, 200);
  assert.equal(local.account, "private");
  assert.equal(local.url, entry.url);
  assert(!integrate(local, remote, 220));
  const removed = editEntry(marked, { hidden: true }, 155);
  assert(removed.edited > marked.edited);
  assert.equal(packet(removed).entry, null);
  const result = integrate(local, packet(removed), 300);
  assert(!curated(result));
  assert.equal(result.title, "Work");
  assert.equal(result.visits, 1);
  assert.equal(result.aliases[0], "Previous");
  assert.equal(integrate(removed, remote, 300), undefined);
  assert(
    !integrate(
      undefined,
      {
        ...remote,
        entry: { ...remote.entry, url: "https://invalid.example/c/one" },
      },
      222,
    ),
  );
});
test("Browser Sync measures features and emits no raw keys", () => {
  vm.runInContext(
    moduleCode("src/features/browser-sync/domain/report.ts"),
    context,
  );
  const report = context.report(
    [
      { key: "mods.chatHistory.v1.private.s.foo", bytes: 45 },
      { key: "mods.chatHistory.v1.private.e.bar", bytes: 95 },
      { key: "private", bytes: 75 },
    ],
    215,
    { items: 12, capacity: 300, perItem: 100 },
    55,
  );
  assert.equal(report.near, 1);
  assert.equal(report.free, 85);
  assert.equal(report.groups[0].name, "AI Chat History");
  assert.equal(report.groups[0].bytes, 140);
  assert.doesNotMatch(JSON.stringify(report), /private|mods\.chatHistory/);
});
