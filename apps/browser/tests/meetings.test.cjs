const test = require("node:test");
const assert = require("node:assert/strict");
const { bundle } = require("./module-harness.cjs");
const {
  wave,
  voiced,
  paragraphs,
  chunkSink,
  meetingPreferences,
  defaultMeetingPreferences,
} = new Function(
  bundle(`
export * from "./src/features/meeting/domain/audio"
export * from "./src/features/meeting/adapters/chunks"
export * from "./src/contracts/meeting"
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
test("Long Meetings drain a full eight-minute batch and the remaining speech in order", async () => {
  const prefs = meetingPreferences.parse({
    ...defaultMeetingPreferences,
    chunkSeconds: 480,
  });
  const results = [],
    sizes = [];
  const sink = chunkSink(
    prefs,
    { fail: assert.fail, text: (t) => results.push(t) },
    new AbortController(),
    async (pcm) => {
      sizes.push(pcm.byteLength);
      return "Batch " + sizes.length;
    },
  );
  const frame = Buffer.alloc(9600, 6).toString("base64");
  for (let i = 0; i < 2401; i++) sink.audio(frame);
  await sink.stop(true);
  assert.deepEqual(results, ["Batch 1", "Batch 2"]);
  assert.deepEqual(sizes, [23040000, 9600]);
  assert.equal(
    meetingPreferences.safeParse({ ...prefs, chunkSeconds: 481 }).success,
    false,
  );
  assert.equal(
    meetingPreferences.safeParse({ ...prefs, silenceMinutes: 0 }).success,
    true,
  );
  assert.equal(
    meetingPreferences.safeParse({ ...prefs, pauseMinutes: -1 }).success,
    false,
  );
});
