const { test } = require("node:test");
const assert = require("node:assert/strict");
const { bundle } = require("./module-harness.cjs");
const sharp = require("sharp");
const { compactPng, copyDimensions, dragCrop, move, fullPageRequest } =
  new Function(
    bundle(`
 export {compactPng} from "./src/features/clipboard/adapters/png-size";
 export {copyDimensions} from "./src/features/clipboard/adapters/full-page-image";
 export {dragCrop,move} from "./src/features/clipboard/domain/markup";
 export {fullPageRequest} from "./src/contracts/full-page-messages";
`) + ";return ModsTest",
  )();

test("oversized PNGs compress without changing decoded pixels", async () => {
  const source = await sharp({
    create: { width: 2500, height: 2400, channels: 3, background: "#338aff" },
  })
    .png({ compressionLevel: 0 })
    .toBuffer();
  const original = new Blob([source], { type: "image/png" });
  assert.ok(original.size > 16 * 1024 ** 2);
  const compact = await compactPng(original);
  assert.ok(compact.size < original.size / 10);
  const decoded = await sharp(Buffer.from(await compact.arrayBuffer()))
    .raw()
    .toBuffer();
  assert.ok(decoded.equals(await sharp(source).raw().toBuffer()));
  assert.equal(await compactPng(compact), compact);
});

test("smaller output bounds both the pixel budget and longest side", () => {
  for (const [width, height] of [
    [1, 98000],
    [29000, 300],
    [11000, 10000],
    [500, 200],
  ]) {
    const small = copyDimensions({ width, height }, true);
    assert.ok(small.width >= 1 && small.height >= 1);
    assert.ok(Math.max(small.width, small.height) <= 16384);
    assert.ok(small.width * small.height * 5 <= 16 * 1024 ** 2);
  }
});
test("dragging a handle keeps the opposite edge fixed and moves stay in bounds", () => {
  const box = { x: 10, y: 20, width: 90, height: 100 };
  const bounds = { width: 200, height: 300 };
  assert.deepEqual(dragCrop(box, box, { x: 40, y: 12 }, "w", bounds), {
    ...box,
    x: 40,
    width: 60,
  });
  assert.deepEqual(dragCrop(box, box, { x: 30, y: 150 }, "se", bounds), {
    ...box,
    width: 20,
    height: 130,
  });
  assert.deepEqual(move(box, -25, 500, bounds), { ...box, x: 0, y: 200 });
});
test("the crop protocol rejects arbitrary drawing commands, oversized labels and color injection", () => {
  const mark = {
    tool: "text",
    color: "#ffffff",
    size: 4,
    text: "hello",
    points: [
      { x: 1, y: 1 },
      { x: 1, y: 1 },
    ],
  };
  const valid = (m) =>
    fullPageRequest.safeParse({
      type: "mods.full-page",
      id: "b6cb758c-e077-482d-ada4-e503edc2aa21",
      action: "save-crop",
      marks: [m],
    }).success;
  assert.equal(valid(mark), true);
  for (const invalid of [
    { color: "url(example)" },
    { points: [] },
    { size: 0 },
    { tool: "script" },
    { text: "x".repeat(201) },
  ])
    assert.equal(valid({ ...mark, ...invalid }), false);
});
