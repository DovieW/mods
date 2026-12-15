const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");

const search = vm.createContext({});
vm.runInContext(
  moduleCode("src/features/page-rules/domain/script-search.ts"),
  search,
);

test("script search treats metacharacters as literals and matches all quoted terms", () => {
  const query = search.literalMatchers('"my.fn(x)" Fetch');
  assert.equal(
    search.matchingExcerpt('const text = "myXfnx"; fetch("/");', query),
    undefined,
  );
  assert.equal(search.matchingExcerpt("my.fn(x);", query), undefined);
  assert.ok(search.matchingExcerpt("my.FN(x); fetch('/');", query));
});

test("source evidence keeps offsets in minified source and reports lines for multiline code", () => {
  const snippet = search.matchingExcerpt(
    " ".repeat(8000) + "fixtureCall();",
    search.literalMatchers("fixtureCall()"),
  );
  assert.equal(snippet.offset, 7940);
  assert.equal(snippet.line, 1);
  assert.equal(search.excerpt("one\ntwo\nthree", 8, 5).line, 3);
  assert.equal(search.excerpt("short", 9000, 10).text, "");
});

test("source indexing reports inaccessible hosts without fetching from them", async () => {
  const context = vm.createContext({
    URL,
    TextEncoder,
    chrome: { permissions: { contains: async () => false } },
    fetch() {
      throw Error("Unexpected network call");
    },
  });
  vm.runInContext(
    moduleCode("src/features/page-rules/adapters/script-index.ts"),
    context,
  );
  const page = { id: 9, url: "https://example.test/" };
  const rows = [
    { id: "file", type: "external", url: "https://assets.test/lib.js" },
  ];
  const index = context.createScriptIndex(page, { documentId: "fixture" });
  await index.scanAll(rows, new AbortController().signal, () => {});
  assert.equal(index.coverage().inaccessible, 1);
  assert.equal(index.read("file"), undefined);
  assert.deepEqual(Array.from(await index.searchHosts(rows)), [
    "https://assets.test/*",
  ]);
});
