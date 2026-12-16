const assert = require("node:assert/strict");
const { test } = require("node:test");
const vm = require("node:vm");
const { bundle } = require("./module-harness.cjs");
const runtime = { URL };
vm.runInNewContext(
  bundle(
    "export * from './src/features/dark-reader/domain/import';export * from './src/features/dark-reader/domain/theme'",
  ),
  runtime,
);
const { importDarkReader, preferences, resolveTheme, defaults } =
  runtime.ModsTest;
const sample = {
  enabled: true,
  theme: { brightness: 90, styleSystemControls: false, scrollbarColor: "" },
  enabledByDefault: true,
  enabledFor: ["docs.example.org"],
  disabledFor: ["example.org"],
  customThemes: [{ url: ["*.example.org"], theme: { engine: "cssFilter" } }],
};
test("Dark Reader merges patterns, custom themes and exact site decisions", () => {
  const { settings } = importDarkReader(sample, preferences({}));
  const p = preferences(JSON.parse(JSON.stringify(settings)));
  const site = (host, forced = false, excluded = false) =>
    resolveTheme(p, host, true, forced, excluded);
  assert.equal(p.theme.scrollbarColor, "");
  assert.equal(p.theme.styleSystemControls, false);
  assert.equal(site("example.org").allowed, false);
  assert.equal(site("docs.example.org").allowed, true);
  assert.equal(site("docs.example.org").theme.engine, "cssFilter");
  assert.equal(site("docs.example.org").theme.brightness, 90);
  assert.equal(site("badexample.org").theme.engine, "dynamicTheme");
  assert.equal(site("example.org", true).allowed, true);
  assert.equal(site("docs.example.org", false, true).allowed, false);
  assert.equal(
    resolveTheme(p, "docs.example.org", false, false, false).allowed,
    false,
  );
  const existing = preferences({
    rules: [{ site: "docs.example.org", action: "never" }],
  });
  const merged = importDarkReader(sample, existing);
  assert.equal(merged.kept, 1);
  assert.equal(
    resolveTheme(merged.settings, "docs.example.org", true, false, false)
      .allowed,
    false,
  );
});
test("Legacy listed-only settings and malformed imports fail safely", () => {
  const p = importDarkReader(
    {
      siteList: ["a.org"],
      applyToListedOnly: true,
      enabled: true,
      theme: { mode: 0 },
    },
    preferences({}),
  ).settings;
  assert.equal(resolveTheme(p, "b.org", true, false, false).allowed, false);
  assert.equal(resolveTheme(p, "a.org", true, false, false).allowed, true);
  assert.throws(() => importDarkReader({}, p));
  assert.throws(() =>
    importDarkReader(
      {
        ...sample,
        disabledFor: Array.from({ length: 513 }, (_, i) => i + ".example.com"),
      },
      p,
    ),
  );
  const { settings, warnings } = importDarkReader(
    {
      ...sample,
      theme: { fontFamily: "a;}body{", stylesheet: "body{}", brightness: -1 },
      disabledFor: ["/x/", "*.org/path", "https://test.org/"],
    },
    preferences({}),
  );
  assert.equal(settings.theme.fontFamily, defaults.fontFamily);
  assert.equal(settings.theme.brightness, 100);
  assert.equal(settings.theme.stylesheet, undefined);
  assert.equal(settings.rules.length, 2);
  assert.ok(warnings.length >= 3);
});

test("maintained styles only match Gmail and known Amazon storefronts", () => {
  const env = {};
  vm.runInNewContext(
    bundle("export * from './src/features/dark-reader/domain/sites'"),
    env,
  );
  const { darkScript, siteStyle } = env.ModsTest;
  assert.equal(siteStyle("mail.google.com"), "gmail");
  for (const host of [
    "www.amazon.com",
    "amazon.co.uk",
    "www.amazon.co.jp",
    "amazon.de",
    "www.amazon.com.au",
  ]) {
    assert.equal(siteStyle(host), "amazon");
    assert.equal(darkScript(host), "site-dark.js");
  }
  for (const host of [
    "amazon.com.example.org",
    "notamazon.com",
    "aws.amazon.com",
    "mail.google.com.invalid",
    "accounts.google.com",
    "gmail.com",
    "amazon.invalid",
  ]) {
    assert.equal(darkScript(host), "automatic-dark.js");
  }
});

test("Discovery defaults on, manual and imported rules never become automatic", () => {
  const p = preferences({});
  assert.equal(p.protectNew, true);
  assert.equal(
    resolveTheme(p, "fresh.example", true, false, false).learn,
    true,
  );
  assert.equal(
    resolveTheme(p, "fresh.example", true, true, false).learn,
    false,
  );
  assert.equal(
    resolveTheme(
      preferences({ learn: false }),
      "fresh.example",
      true,
      false,
      false,
    ).learn,
    false,
  );
  const imported = preferences(importDarkReader(sample, p).settings);
  assert.equal(imported.rules[0].source, "imported");
  assert.equal(
    resolveTheme(imported, "docs.example.org", true, false, false).learn,
    false,
  );
  const manual = preferences({
    rules: [{ site: "example.org", source: "manual", action: "inherit" }],
  });
  assert.equal(manual.rules[0].source, "manual");
  assert.equal(
    resolveTheme(manual, "a.example.org", true, false, false).learn,
    false,
  );
});
