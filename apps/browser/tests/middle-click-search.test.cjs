const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");
const policy = vm.createContext({ URL, TextEncoder, TextDecoder });
vm.runInContext(
  moduleCode("src/features/middle-click-search/domain/search.ts"),
  policy,
);

test("middle-click search validates the destination and encodes the full selection", () => {
  const { defaults, validTemplate, searchUrl } = policy;
  assert.equal(defaults.enabled, false);
  assert.equal(validTemplate("https://%s.example.test/path"), false);
  assert.equal(validTemplate("https://name:secret@example.test/?q=%s"), false);
  assert.equal(validTemplate("ftp://example.test/?q=%s"), false);
  assert.equal(
    searchUrl("example.test/path", defaults),
    "https://example.test/path",
  );
  assert.equal(
    searchUrl("a & b", defaults),
    "https://www.google.com/search?q=a%20%26%20b",
  );
  assert.equal(
    searchUrl("https://example.test", { ...defaults, alwaysSearch: true }),
    "https://www.google.com/search?q=https%3A%2F%2Fexample.test",
  );
  assert.equal(
    searchUrl("A\ud800", defaults),
    "https://www.google.com/search?q=A%EF%BF%BD",
  );
  assert.equal(searchUrl("a".repeat(8001), defaults), undefined);
});
