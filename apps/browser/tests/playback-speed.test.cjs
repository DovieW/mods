const assert = require("node:assert/strict");
const { test } = require("node:test");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");

const runtime = { URL };
vm.createContext(runtime);
vm.runInContext(
  moduleCode("src/features/playback-speed/domain/settings.ts"),
  runtime,
);
vm.runInContext(
  moduleCode("src/features/playback-speed/domain/import.ts"),
  runtime,
);

test("playback defaults and site rules honor whole path segments and profile priority", () => {
  const settings = runtime.settingsFrom({ enabled: true, mode: "whitelist" });
  const rules = runtime.rulesFrom([
    { pattern: "example.com", mode: "allow", subdomains: true },
    {
      pattern: "https://learn.example.com/lesson/",
      mode: "speed",
      rate: 2.25,
      lock: true,
      profilePriority: 2,
    },
    {
      pattern: "https://learn.example.com/lesson",
      mode: "speed",
      rate: 1.5,
      profilePriority: 1,
    },
    { pattern: "https://learn.example.com/lesson/private", mode: "exclude" },
  ]);
  assert.equal(
    runtime.pagePolicy(settings, rules, "https://learn.example.com/lesson/1")
      .rate,
    2.25,
  );
  assert.equal(
    runtime.pagePolicy(settings, rules, "https://learn.example.com/lesson/1")
      .lock,
    true,
  );
  assert.equal(
    runtime.pagePolicy(settings, rules, "https://learn.example.com/lessons")
      .rate,
    undefined,
  );
  assert.equal(
    runtime.pagePolicy(
      settings,
      rules,
      "https://learn.example.com/lesson/private",
    ),
    undefined,
  );
  assert.equal(
    runtime.pagePolicy(settings, rules, "https://badexample.com/lesson"),
    undefined,
  );
  assert.equal(settings.rateStep, 0.5);
  assert.equal(settings.seekStep, 5);
});

test("seeks land in a playable range and retain page movement when no change is possible", () => {
  const ranges = [
    [10, 20],
    [30, 40],
  ];
  assert.equal(runtime.seekPosition(18, 5, ranges), 20);
  assert.equal(runtime.seekPosition(19, 10, ranges), 30);
  assert.equal(runtime.seekPosition(32, -10, ranges), 20);
  assert.equal(runtime.seekPosition(40, 5, ranges), undefined);
  assert.equal(runtime.seekPosition(10, -5, ranges), undefined);
  assert.equal(runtime.seekPosition(12, 5, []), undefined);
});

test("legacy playback import preserves exact host exclusions and reports unsupported items", () => {
  const preview = runtime.previewImport({
    blacklist: "example.com\n/expression.*$/",
    rememberSpeed: true,
    lastSpeed: 1.25,
    keyBindings: [
      { action: "faster", keyCode: 38, value: 0.5 },
      { action: "slower", code: "ArrowRight", value: 0.5 },
      { action: "fast", code: "KeyG", value: 1.75 },
      { action: "mark", code: "KeyM", value: 0 },
    ],
    customCSS: "controller { display: none }",
  });
  assert.equal(preview.rules.length, 1);
  assert.equal(preview.rules[0].mode, "exclude");
  assert.equal(preview.rules[0].subdomains, false);
  assert.equal(preview.settings.rate, 1.25);
  assert.equal(preview.settings.preferred, 1.75);
  assert.equal(preview.skipped.length, 3);
  const keys = runtime.importedKeys(preview.keys);
  assert.equal(keys.faster, "ArrowUp");
  assert.equal(keys.slower, "ArrowRight");
  assert.equal(keys.advance, "");
  assert.equal(keys.rewind, "ArrowLeft");
});

test("shortcut overrides use top-level and specific URL rules independently of speed", () => {
  const settings = runtime.settingsFrom({
    enabled: true,
    shortcutMode: "both",
    shortcutRules: [
      { pattern: "example.com", subdomains: true, mode: "page" },
      {
        pattern: "https://video.example.com/shows",
        mode: "override",
        keys: { faster: "KeyK" },
      },
      { pattern: "player.test", mode: "page" },
    ],
  });
  const policy = (url) =>
    runtime.shortcutPolicy(settings, url, "https://player.test/");
  assert.equal(policy("https://video.example.com/shows/1").keys.faster, "KeyK");
  assert.equal(policy("https://video.example.com/shows/1").mode, "override");
  assert.equal(policy("https://video.example.com/shows-old").mode, "page");
  assert.equal(policy("https://other.test").mode, "page");
  assert.equal(
    runtime.shortcutPolicy(settings, "https://other.test", "https://other.test")
      .mode,
    "both",
  );
  assert(runtime.pagePolicy(settings, [], "https://example.com"));
  assert.equal(
    runtime.settingsFrom({ overlay: { padding: 0 } }).overlay.padding,
    12,
  );
});

test("disabled site rules have no effect on access or speed", () => {
  const url = "https://example.org/";
  for (const mode of ["exclude", "allow", "speed"]) {
    const rules = runtime.rulesFrom([
      { pattern: "example.org", mode, disabled: true, rate: 2 },
    ]);
    assert.equal(runtime.isExcluded(rules, url), false);
    assert.equal(
      runtime.pagePolicy(
        runtime.settingsFrom({ enabled: true, mode: "whitelist" }),
        rules,
        url,
      ),
      undefined,
    );
    assert.equal(
      runtime.pagePolicy(
        runtime.settingsFrom({ enabled: true, mode: "blacklist" }),
        rules,
        url,
      ).rate,
      undefined,
    );
  }
});
