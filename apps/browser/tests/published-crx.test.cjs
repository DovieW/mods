const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

async function fixture(t) {
  const { filename, retainPublished } =
    await import("../scripts/published-crx.mjs");
  const directory = await fs.mkdtemp(join(tmpdir(), "publication-test-"));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  const archive = join(directory, "releases");
  await fs.mkdir(archive);
  const config = { id: "fixture", origin: "https://example.test" };
  const save = (version, data) =>
    fs.writeFile(join(archive, filename(version)), data);
  const stage = async (previous, data, identity = config) => {
    const extension = await fs.mkdtemp(join(directory, "public-"));
    const confirm = await retainPublished({
      config: identity,
      directory,
      archive,
      extension,
      previous,
      fetchAsset: async (url) => {
        assert.equal(
          url,
          identity.origin + "/browser-mods/" + filename(previous),
        );
        return new Response(data);
      },
    });
    return { confirm, extension };
  };
  return { stage, save, config, directory };
}

test("only already published CRXs survive the next deployment", async (t) => {
  const { stage, save, directory } = await fixture(t);
  await save("1.0.0", "first");
  await save("1.0.1", "second");
  await save("1.0.2", "never published");
  const first = await stage(null);
  assert.deepEqual(await fs.readdir(first.extension), []);
  await first.confirm("1.0.0", Buffer.from("first"));
  const second = await stage("1.0.0", "first");
  assert.deepEqual(await fs.readdir(second.extension), [
    "browser-mods-1.0.0.crx",
  ]);
  await second.confirm("1.0.1", Buffer.from("second"));
  const third = await stage("1.0.1", "second");
  assert.deepEqual((await fs.readdir(third.extension)).sort(), [
    "browser-mods-1.0.0.crx",
    "browser-mods-1.0.1.crx",
  ]);
  assert.equal(
    await fs.readFile(join(third.extension, "browser-mods-1.0.0.crx"), "utf8"),
    "first",
  );
  const receipt = JSON.parse(
    await fs.readFile(join(directory, "published-crx.json")),
  );
  assert.deepEqual(Object.keys(receipt.records), ["1.0.0", "1.0.1"]);
});

test("tampering, absent feeds and cross-identity reuse stop publication", async (t) => {
  const { stage, save, config } = await fixture(t);
  const initial = await stage(null);
  await initial.confirm("1.0.0", Buffer.from("first"));
  await save("1.0.0", "tampered");
  await assert.rejects(stage("1.0.1", "second"), /Restore the verified/);
  await assert.rejects(stage("1.0.0", "tampered"), /differs/);
  await assert.rejects(stage(null), /feed is missing/);
  await assert.rejects(
    stage("1.0.0", "first", { ...config, id: "changed" }),
    /identity/,
  );
  await assert.rejects(
    stage("1.0.0", "first", { ...config, origin: "https://other.test" }),
    /identity/,
  );
});

test("retained CRX paths are bounded Chrome versions", async () => {
  const { filename } = await import("../scripts/published-crx.mjs");
  for (const value of [
    "../1.2.3",
    "1.02.0",
    "2.3.4/secret",
    "65536.1.2",
    null,
  ]) {
    assert.throws(() => filename(value), /version/);
  }
});
