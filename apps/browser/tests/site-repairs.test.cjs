const assert = require("node:assert/strict");
const { test } = require("node:test");
const vm = require("node:vm");
const { bundle } = require("./module-harness.cjs");
const runtime = {};
vm.runInNewContext(
  bundle("export * from './src/features/dark-reader/domain/repairs'"),
  runtime,
);
const { repairCss, validateRepairs } = runtime.ModsTest;
test("repairs are bounded and isolated by exact storefront", () => {
  const rule = {
    selector: "#price > span.amount",
    property: "color",
    value: "ink",
  };
  const css = (r, host = "www.amazon.com") =>
    repairCss(host, { "www.amazon.com": [r] });
  assert.match(css(rule), /color:var\(--bm-ink\)!important/);
  for (const host of [
    "mail.google.com",
    "amazon.com",
    "www.amazon.com.evil",
    "aws.amazon.com",
  ])
    assert.equal(css(rule, host), "");
  for (const bad of [
    { selector: "body *" },
    { selector: ".a{display:none}" },
    { selector: "[value]" },
    { property: "display" },
    { value: "url(https://example.org)" },
  ]) {
    assert.equal(css({ ...rule, ...bad }), "");
    assert.throws(() => validateRepairs([{ ...rule, ...bad }]));
  }
  assert.throws(() => validateRepairs(Array(31).fill(rule)));
});
