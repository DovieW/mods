const { test } = require("node:test");
const assert = require("node:assert/strict");

test("popup and launcher may use settings metadata but cannot bundle Options views", async () => {
  const { checkBundles } = await import("../scripts/checks/bundles.mjs");
  const shared = "dist/settings.js";
  const options = "dist/options.js";
  const outputs = {
    [shared]: { inputs: { "src/features/workspace/ui/model.ts": {} } },
    [options]: {
      inputs: { "src/features/workspace/ui/settings-panels.tsx": {} },
    },
    "dist/popup.js": { inputs: {}, imports: [shared] },
    "dist/launcher.js": { inputs: {}, imports: [shared] },
  };
  assert.deepEqual(checkBundles({ outputs }, {}), []);
  for (const name of ["dist/popup.js", "dist/launcher.js"]) {
    outputs[name].imports.push(options);
    assert(
      checkBundles({ outputs }, {}).includes(
        name + ": Options views were bundled",
      ),
    );
    outputs[name].imports.pop();
  }
});
test("bundle checks reject worker/UI mixing and test bridges", async () => {
  const { checkBundles } = await import("../scripts/checks/bundles.mjs");
  const bad = {
    outputs: {
      "dist/background.js": {
        inputs: { "src/features/media/ui/view.ts": {}, "tests/runtime.ts": {} },
      },
    },
  };
  assert.equal(
    checkBundles(bad, { "dist/background.js": "ModsTest.runtime" }).length,
    3,
  );
  const valid = {
    outputs: {
      "dist/background.js": { inputs: { "src/composition/worker.ts": {} } },
      "dist/popup.js": { inputs: { "src/ui/dom.ts": {} } },
    },
  };
  assert.deepEqual(checkBundles(valid, {}), []);
});
test("experiment sources and instrumentation cannot enter a release bundle", async () => {
  const { checkBundles } = await import("../scripts/checks/bundles.mjs");
  const bad = {
    outputs: {
      "dist/popup.js": {
        inputs: { "experiments/ui-runtime/component.tsx": {} },
      },
    },
  };
  assert.equal(
    checkBundles(bad, { "dist/popup.js": "globalThis.ModsUiFixture" }).length,
    2,
  );
});

test("a shared chunk cannot put the UI renderer in the offscreen document", async () => {
  const { checkBundles } = await import("../scripts/checks/bundles.mjs");
  const errors = checkBundles(
    {
      outputs: {
        "dist/offscreen.js": { inputs: {}, imports: ["dist/chunks/shared.js"] },
        "dist/chunks/shared.js": {
          inputs: { "node_modules/@tanstack/redact/dist/dom/index.js": {} },
        },
      },
    },
    {},
  );
  assert.deepEqual(errors, [
    "dist/offscreen.js: UI renderer in non-UI context",
  ]);
});

test("the native OpenAI companion stays out of Chrome bundles", async () => {
  const { checkBundles } = await import("../scripts/checks/bundles.mjs");
  for (const input of [
    "src/native-ai/client.ts",
    "node_modules/openai/client.mjs",
  ]) {
    assert.match(
      checkBundles(
        {
          outputs: { "dist/background.js": { inputs: { [input]: {} } } },
        },
        {},
      ).join("\n"),
      /native OpenAI companion code was bundled/,
    );
  }
});

test("the script explanation SDK is reachable from Options and Assistant", async () => {
  const { checkBundles } = await import("../scripts/checks/bundles.mjs");
  const chunk = "dist/chunks/explanation.js";
  const outputs = {
    "dist/options.js": { inputs: {}, imports: [chunk] },
    [chunk]: { inputs: { "node_modules/openai/client.mjs": {} } },
  };
  assert.deepEqual(checkBundles({ outputs }, {}), []);
  outputs["dist/popup.js"] = { inputs: {}, imports: [chunk] };
  assert.match(
    checkBundles({ outputs }, {}).join("\n"),
    /dist\/popup\.js.*OpenAI/,
  );
});

test("the Agents SDK loads only in the sidebar", async () => {
  const { checkBundles } = await import("../scripts/checks/bundles.mjs");
  const chunk = "dist/chunks/agents.js";
  const outputs = {
    "dist/assistant.js": { inputs: {}, imports: [chunk] },
    [chunk]: {
      inputs: { "node_modules/@openai/agents-core/dist/index.mjs": {} },
    },
  };
  assert.deepEqual(checkBundles({ outputs }, {}), []);
  outputs["dist/options.js"] = { inputs: {}, imports: [chunk] };
  assert.match(
    checkBundles({ outputs }, {}).join("\n"),
    /dist\/options\.js.*Agents SDK outside the assistant/,
  );
});
