const test = require("node:test");
const assert = require("node:assert/strict");
const { bundle } = require("./module-harness.cjs");
const { wave, voiced, paragraphs } = new Function(
  bundle(`
export * from "./src/features/meeting/domain/audio"
export * from "./src/features/meeting/domain/paragraphs"
`) + ";return ModsTest",
)();
test("Meeting audio uses 24 kHz mono signed PCM and ignores silence", () => {
  assert.equal(voiced(new Int16Array(4800)), false);
  const data = Int16Array.of(1200, -1200, 0);
  assert.equal(voiced(data), true);
  const file = Buffer.from(wave(data));
  assert.equal(file.toString("ascii", 0, 4), "RIFF");
  assert.equal(file.readUInt32LE(4), file.length - 8);
  assert.equal(file.readUInt16LE(22), 1);
  assert.equal(file.readUInt32LE(24), 24000);
  assert.equal(file.readUInt16LE(34), 16);
  assert.equal(file.readUInt32LE(40), file.length - 44);
  assert.equal(file.readInt16LE(46), -1200);
});
test("Paragraphs preserve citations, pauses and notes without modifying stored text", () => {
  const parts = [
    "A short",
    "sentence.",
    "Next",
    "slide",
    "Break",
    "New point",
  ].map((text, i) => ({
    kind: i === 3 ? "image" : "speech",
    seq: i + 1,
    at: i === 5 ? 60000 : i * 6000,
    text,
  }));
  const grouped = paragraphs(parts, 0);
  assert.deepEqual(
    grouped.map((p) => p.text),
    ["A short sentence.", "Next", "slide", "Break", "New point"],
  );
  assert.equal(parts[0].text, "A short");
  assert.deepEqual(paragraphs(parts, 2), parts);
});
