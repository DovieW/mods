const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");

const policy = vm.createContext({ URL });
vm.runInContext(moduleCode("src/features/video-save/domain/video.ts"), policy);
const address = new URL("https://media.example.test/cut/index.m3u8");
const playlist =
  "#EXTM3U\n#EXTINF:3,\none.ts\n#EXTINF:3,\ntwo.ts\n#EXT-X-ENDLIST";

test("HLS parsing keeps the media sequence and rejects encryption, live input and cross-host parts", () => {
  const plan = policy.parseHls(playlist, address);
  assert.equal(plan.extension, "ts");
  assert.deepEqual(Array.from(plan.parts), [
    "https://media.example.test/cut/one.ts",
    "https://media.example.test/cut/two.ts",
  ]);
  assert.throws(
    () =>
      policy.parseHls(
        playlist.replace(
          "#EXTM3U",
          '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"',
        ),
        address,
      ),
    /encryption/,
  );
  assert.throws(
    () => policy.parseHls(playlist.replace("#EXT-X-ENDLIST", ""), address),
    /finished/,
  );
  assert.throws(
    () =>
      policy.parseHls(
        playlist.replace("one.ts", "https://elsewhere.example.test/one.ts"),
        address,
      ),
    /different host/,
  );
  const fragmented = policy.parseHls(
    playlist.replace("#EXTM3U", '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"'),
    address,
  );
  assert.equal(fragmented.extension, "mp4");
  assert.equal(fragmented.parts[0], "https://media.example.test/cut/init.mp4");
});

test("HLS master supports a same-origin audio rendition and retains the muxed path", () => {
  const master =
    '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="remote",URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=2000,AUDIO="remote"\nexternal.m3u8';
  assert.equal(
    policy.parseHls(master, address).audio,
    "https://media.example.test/cut/audio.m3u8",
  );
  assert.throws(() =>
    policy.parseHls(
      master.replace("audio.m3u8", "https://elsewhere.example.test/audio.m3u8"),
      address,
    ),
  );
  const plan = policy.parseHls(
    master + '\n#EXT-X-STREAM-INF:BANDWIDTH=1000,AUDIO="muxed"\nmuxed.m3u8',
    address,
  );
  assert.equal(plan.variant, "https://media.example.test/cut/muxed.m3u8");
});

test("writes segments in order, closes on success and leaves no partial file on failure", async () => {
  const segments = new Map();
  const scope = vm.createContext({
    URL,
    Uint8Array,
    TextDecoder,
    AbortSignal,
    fetch: async (url) =>
      new Response(segments.get(url), {
        status: segments.has(url) ? 200 : 404,
      }),
  });
  vm.runInContext(
    moduleCode("src/features/video-save/adapters/stream.ts"),
    scope,
  );

  const parts = [
    "https://media.example.test/first",
    "https://media.example.test/second",
  ];
  const one = new Uint8Array(376);
  one[0] = one[188] = 0x47;
  const two = one.slice();
  two[20] = 36;
  segments.set(parts[0], one);
  segments.set(parts[1], two);
  function output() {
    const writes = [];
    return {
      writes,
      closed: false,
      aborted: false,
      async write(data) {
        writes.push(Buffer.from(data));
      },
      async close() {
        this.closed = true;
      },
      async abort() {
        this.aborted = true;
        this.writes.length = 0;
      },
    };
  }
  const controller = new AbortController();
  const done = output();
  const progress = [];
  await scope.saveStream(
    { parts, extension: "ts" },
    done,
    controller.signal,
    (count) => progress.push(count),
  );
  assert.deepEqual(Buffer.concat(done.writes), Buffer.concat([one, two]));
  assert.deepEqual(progress, [1, 2]);
  assert.equal(done.closed, true);
  segments.set(parts[1], new Uint8Array(189));
  const failed = output();
  await assert.rejects(
    scope.saveStream(
      { parts, extension: "ts" },
      failed,
      controller.signal,
      () => {},
    ),
    /unexpected format/,
  );
  assert.equal(failed.aborted, true);
  assert.equal(failed.closed, false);
  assert.equal(failed.writes.length, 0);
});
