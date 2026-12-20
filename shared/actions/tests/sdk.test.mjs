import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { ActionFailure, library } from "../typescript/index.ts";
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const { program, reject } = read("./contract.json");
const { actions } = read("../catalog.json");
const check = (data) => library("android", actions, data);
test("checked-in examples and rejection cases", () => {
  for (const path of readdirSync(new URL("../examples/", import.meta.url))) {
    const example = read("../examples/" + path);
    library(example.platform, actions, [example]).preview(example.id);
  }
  for (const steps of reject)
    assert.throws(() => check([{ ...program[0], steps }, program[1]]));
  assert.throws(() => check([...program, program[0]]));
  assert.throws(() =>
    check([
      {
        ...program[0],
        steps: Array(100).fill({ call: "volume", parameters: { value: 20 } }),
      },
      program[1],
    ]),
  );
});
test("conditional, inputs, named output, immutable revision", async () => {
  for (const connected of [true, false]) {
    const source = structuredClone(program),
      sdk = check(source),
      seen = [];
    source[0].steps = [];
    const report = await sdk.run("listen", async (spec, args) => {
      seen.push([spec.id, args]);
      return spec.id === "bluetooth.inspect" ? { connected } : {};
    });
    assert.equal(report.code, "ok");
    assert.deepEqual(
      seen[1],
      connected
        ? ["audio.set-volume", { percent: 42 }]
        : ["bluetooth.ensure-enabled", {}],
    );
    assert(!JSON.stringify(report).includes("buds"));
  }
});
test("cancel, timeout, recoverable error, safe retry", async () => {
  const controller = new AbortController();
  controller.abort();
  assert.equal(
    (
      await check(program).run("listen", async () => assert.fail(), {
        signal: controller.signal,
      })
    ).code,
    "cancelled",
  );
  const first = program[0].steps[0];
  const sample = (extra) =>
    check([{ ...program[0], steps: [{ ...first, ...extra }] }]);
  assert.equal(
    (
      await sample({ timeoutMs: 100 }).run(
        "listen",
        () => new Promise(() => {}),
      )
    ).code,
    "timeout",
  );
  assert.equal(
    (
      await sample({ onError: "continue" }).run("listen", async () => {
        throw Error("private");
      })
    ).code,
    "partial",
  );
  let count = 0;
  assert.equal(
    (
      await sample({ retries: 1 }).run("listen", async () => {
        if (++count === 1) throw new ActionFailure("retryable");
        return { connected: true };
      })
    ).code,
    "ok",
  );
  assert.equal(count, 2);
});

test("Desktop signature, app boundary and monotonic revisions", async () => {
  const { inspectPublication } = await import("../typescript/index.ts");
  const { publisher, bundle } = read("./signed.json");
  const raw = JSON.stringify(bundle);
  const accepted = await inspectPublication(raw, "android", actions);
  assert.equal(accepted.publisher, publisher);
  assert.equal(accepted.routines[0].id, "focus");
  await assert.rejects(inspectPublication(raw, "browser", actions));
  await assert.rejects(
    inspectPublication(raw, "android", actions, { ...accepted, revision: 10 }),
  );
  await assert.rejects(
    inspectPublication(raw, "android", actions, {
      ...accepted,
      publisher: "other",
    }),
  );
  await assert.rejects(
    inspectPublication(
      JSON.stringify({ ...bundle, payload: btoa("{}") }),
      "android",
      actions,
    ),
  );
});

test("branch on failure, missing outputs, source restrictions and result types", async () => {
  const fixture = read("./contract.json");
  for (const [key, expected] of [
    ["recover", "partial"],
    ["unavailable", "missing-result"],
  ]) {
    const sdk = check([{ ...program[0], steps: fixture[key] }]);
    const report = await sdk.run("listen", async (action) => {
      if (action.id === "bluetooth.inspect")
        throw new ActionFailure("no-device");
      return {};
    });
    assert.equal(report.code, expected);
    assert.deepEqual(
      report.steps.map((s) => s.code),
      key === "recover" ? ["no-device", "ok"] : ["no-device"],
    );
    assert.equal(
      (await sdk.run("listen", () => assert.fail(), { context: "remote" }))
        .code,
      "not-allowed",
    );
  }
  assert.equal(
    (await check(program).run("listen", async () => ({ connected: 1 }))).code,
    "invalid-result",
  );
});

test("entry IDs, keys and history are bounded and local", async () => {
  const { emptyLibrary, recent, localLibrary } =
    await import("../typescript/index.ts");
  assert.equal(new Set(actions.map((item) => item.id)).size, actions.length);
  for (const item of actions) {
    assert.equal(Object.hasOwn(item.outputs, "ok"), false);
    assert.deepEqual(
      item.contexts,
      item.platform === "android"
        ? ["manual", "routine", "nfc"]
        : ["manual", "routine"],
    );
  }
  const state = { ...emptyLibrary(), local: program, disabled: ["volume"] };
  assert(!localLibrary("android", actions, state).enabled("listen"));
  for (let i = 0; i <= 200; ++i) {
    state.history = recent(state, {
      id: "listen",
      source: "manual",
      code: "ok",
      steps: [],
      ms: i,
    });
  }
  assert.equal(state.history.length, 200);
  assert.equal(state.history.at(-1).ms, 1);
});
