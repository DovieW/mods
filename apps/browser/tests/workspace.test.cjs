const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");
function load() {
  const c = vm.createContext({});
  vm.runInContext(
    moduleCode("src/features/workspace/domain/preferences.ts"),
    c,
  );
  return c;
}
test("UI preferences reject invalid enums and bound untrusted arrays", () => {
  const c = load();
  assert.equal(
    c.parsePreferences({ layout: "oops", pins: Array(201).fill("x") }).layout,
    "favorites",
  );
  assert.equal(
    c.parsePreferences({ placement: "centered" }).placement,
    "centered",
  );
  assert.equal(c.validatePreferences({ layout: "favorites" }), false);
  assert.equal(c.validatePreferences(c.parsePreferences(null)), true);
  const olderBackup = c.parsePreferences(null);
  delete olderBackup.paletteWeights;
  assert.equal(
    c.parsePreferences({ paletteWeights: { History: 10 } }).paletteWeights
      .History,
    10,
  );
  assert.deepEqual(
    Object.keys(
      c.parsePreferences({
        paletteWeights: { History: 11, Actions: -1, Unknown: 3 },
      }).paletteWeights,
    ),
    [],
  );
  delete olderBackup.popupWidth;
  delete olderBackup.popupItems;
  delete olderBackup.popupModes;
  delete olderBackup.chatgptCopyClipboard;
  delete olderBackup.chatgptActivitySeconds;
  for (const key of Object.keys(olderBackup))
    if (key.startsWith("screenshotLabel")) delete olderBackup[key];
  olderBackup.showScreenshotUrl = false;
  assert.equal(c.validatePreferences(olderBackup), true);
  assert.equal(c.parsePreferences(olderBackup).popupWidth, 520);
  assert.equal(c.parsePreferences({ popupWidth: 401 }).popupWidth, 520);
  assert.equal(
    c.validatePreferences({ ...c.parsePreferences(null), popupWidth: 401 }),
    false,
  );
  assert.equal(
    c.validatePreferences({ ...c.parsePreferences(null), popupWidth: 800 }),
    true,
  );
  assert.equal(c.parsePreferences(olderBackup).chatgptCopyClipboard, true);
  assert.equal(c.parsePreferences(olderBackup).chatgptActivitySeconds, 60);
  assert.equal(
    c.parsePreferences({ chatgptActivitySeconds: 90 }).chatgptActivitySeconds,
    90,
  );
  assert.equal(
    c.parsePreferences({ chatgptActivitySeconds: -1 }).chatgptActivitySeconds,
    60,
  );
  const miniBackup = {
    ...c.parsePreferences(null),
    popupItems: ["media-controls"],
    popupModes: { "media-controls": "expanded" },
  };
  assert.equal(c.validatePreferences(miniBackup), true);
  assert.equal(
    c.parsePreferences(miniBackup).popupModes["media-controls"],
    "expanded",
  );
  assert.equal(
    c.validatePreferences({
      ...miniBackup,
      popupModes: { "copy-url": "expanded" },
    }),
    false,
  );

  assert.deepEqual(Array.from(c.parsePreferences(olderBackup).popupItems), []);
  assert.deepEqual(
    Array.from(
      c.parsePreferences({
        popupItems: [
          "rdp-tools",
          "copy-url",
          "rdp-tools",
          "unknown",
          "open-palette",
        ],
      }).popupItems,
    ),
    ["rdp-tools", "copy-url"],
  );
  assert.equal(
    c.parsePreferences(olderBackup).screenshotLabelCorner,
    "bottom-right",
  );
  assert.equal(
    c.parsePreferences(olderBackup).screenshotLabelTextColor,
    "#ffeb00",
  );
  assert.equal(
    c.validatePreferences({
      ...c.parsePreferences(null),
      screenshotLabelBackgroundColor: "transparent",
    }),
    false,
  );

  assert.equal(
    c.validatePreferences({
      ...c.parsePreferences(null),
      includeDisabled: "yes",
    }),
    false,
  );
});
test("TSX cannot bypass browser API context checks", async () => {
  const { checkSource } = await import("../scripts/checks/architecture.mjs");
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mods-tsx-"));
  try {
    fs.mkdirSync(path.join(root, "ui"));
    fs.writeFileSync(
      path.join(root, "ui", "bad.tsx"),
      "export const Bad=()=> <button onClick={()=>chrome.tabs.query({})}>Bad</button>",
    );
    assert.match(checkSource(root).join("\n"), /forbidden/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("React and renderer in worker bundles fail packaging", async () => {
  const { checkBundles } = await import("../scripts/checks/bundles.mjs");
  assert.match(
    checkBundles(
      {
        outputs: {
          "dist/background.js": {
            inputs: { "node_modules/@tanstack/redact/index.js": {} },
          },
        },
      },
      {},
    ).join("\n"),
    /renderer/,
  );
  assert.match(
    checkBundles(
      {
        outputs: {
          "dist/popup.js": { inputs: { "node_modules/react/index.js": {} } },
        },
      },
      {},
    ).join("\n"),
    /native React/,
  );
});
test("disabled commands cannot be invoked through a different UI surface", async () => {
  const { createHarness } = require("./chrome-mock.cjs");
  const h = createHarness({ sync: { "mods.ui.v1.disabled": ["Clipboard"] } });
  await h.drain();
  await assert.rejects(h.run("copy-url"));
});

test("library routes and search cover all pages and individual controls", () => {
  const c = vm.createContext({});
  vm.runInContext(
    moduleCode("src/features/workspace/domain/settings-catalog.ts"),
    c,
  );
  assert.equal(c.optionsSections.length, 9);
  assert.equal(
    c.optionsSections.slice(0, 7).flatMap(([, pages]) => pages).length,
    34,
  );
  assert.equal(c.settingsPages.length, 48);
  assert.equal(
    c.optionsRoute(c.optionsHash("Sites & rules")).page,
    "Sites & pages",
  );
  assert.ok(!c.optionsSections.flatMap(([, pages]) => pages).includes("Rules"));
  assert.equal(
    c.optionsRoute(c.optionsHash("ChatGPT History")).page,
    "AI Chat History",
  );
  assert.equal(c.optionsRoute("").page, "All mods");
  for (const name of [
    "Favorites",
    ...c.optionsSections.map(([name]) => name),
    ...c.settingsPages,
  ]) {
    assert.equal(c.optionsRoute(c.optionsHash(name)).page, name);
  }
  for (const page of c.settingsPages) {
    const { keywords, search } = c.settingsPage(page);
    assert.ok(keywords.trim().split(/\s+/).length >= 2);
    for (const [control, , words] of search) {
      assert.ok(words.trim().split(/\s+/).length >= 2);
      assert.equal(
        c.optionsRoute(c.optionsHash(page, control)).control,
        control,
      );
    }
  }
  for (const [query, page, control] of [
    ["Dark Reader", "Dark mode", ""],
    ["darkreader", "Dark mode", ""],
    ["speed controller whitelist", "Playback Speed", "playback-site-rules"],
    ["stop youtube on load", "Media controls", "youtube-background-autoplay"],
    ["AI thinking level", "AI provider", "ai-provider-effort"],
    ["ctrl+shift+p", "Command palette", ""],
    [
      "screen capture watermark position",
      "Screenshots",
      "screenshotLabelCorner",
    ],
  ]) {
    const top = c.searchSettings(query)[0];
    assert.equal(top?.page, page, query);
    assert.equal(top?.control, control, query);
  }
  assert.equal(c.searchSettings("...").length, 0);
});
