const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");
const context = {};
vm.runInNewContext(
  moduleCode("src/features/assistant/domain/python-memory.ts"),
  context,
);
const { reusablePython } = context;
test("Python memory recognizes reusable parsing and excludes free text and identifiers", () => {
  for (const source of [
    "print(len(page))",
    "from bs4 import BeautifulSoup\nsoup = BeautifulSoup(page, 'html.parser')\nfor row in soup.select('table tr'):\n    print([cell.get_text(strip=True) for cell in row.find_all('td')])",
    "import json\nprint(json.loads(parameter))",
    "print(page.splitlines()[:10])",
    "print('\\n'.join(page.splitlines()))",
  ])
    assert.equal(reusablePython(source), true, source);
  for (const source of [
    "",
    "print('owner@example.test')",
    "print('https://example.test/path')",
    "print(page) # private",
    "print(12345678)",
    "print('private')",
    "print(password)",
    "print('html' + 'private')",
    "print('\\\\u003c')",
    "print('123')",
    "import js",
    "from js import fetch",
    "exec(parameter)",
    "import os",
    "print(foo_bar)",
    "print('html')\u200c",
    "print(page)".repeat(400),
  ])
    assert.equal(reusablePython(source), false, source);
});
