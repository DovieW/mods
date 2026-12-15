const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { unzipSync, zipSync, strToU8 } = require("fflate");

(async () => {
  const temporary = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-extension-tools-"),
  );
  const extension = path.join(temporary, "extension");
  const target = path.join(temporary, "target");
  let context;
  try {
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    await fs.mkdir(target);
    await fs.writeFile(
      path.join(target, "manifest.json"),
      JSON.stringify({
        name: "Profile fixture extension",
        version: "1.0",
        manifest_version: 3,
      }),
    );
    const manifest = path.join(extension, "manifest.json");
    const metadata = JSON.parse(await fs.readFile(manifest, "utf8"));
    metadata.optional_permissions = metadata.optional_permissions.filter(
      (key) => key !== "management",
    );
    metadata.permissions.push("management");
    metadata.host_permissions = [
      "https://clients2.google.com/*",
      "https://clients2.googleusercontent.com/*",
    ];
    await fs.writeFile(manifest, JSON.stringify(metadata));

    context = await chromium.launchPersistentContext(
      path.join(temporary, "profile"),
      {
        channel: "chromium",
        headless: true,
        viewport: { width: 1260, height: 900 },
        args: [
          `--disable-extensions-except=${extension},${target}`,
          `--load-extension=${extension},${target}`,
        ],
      },
    );
    context.setDefaultTimeout(8000);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const origin = `chrome-extension://${new URL(worker.url()).host}`;
    const options = await context.newPage();
    await options.goto(origin + "/options.html#Extension%20manager");
    const fixture = "Profile fixture extension";
    const disable = options.getByRole("button", { name: `Disable ${fixture}` });
    await disable.waitFor();
    assert(
      await options.getByRole("checkbox", { name: /Keep Dovie/ }).isDisabled(),
    );
    await options.getByLabel("Profile name").fill("My extensions");
    await options.getByRole("button", { name: "Save current profile" }).click();
    await options.getByText("Profile saved.").waitFor();
    await options.getByRole("checkbox", { name: `Keep ${fixture} on` }).click();
    await options.getByText("Protection updated.").waitFor();
    assert(await disable.isDisabled());
    await options.getByRole("checkbox", { name: `Keep ${fixture} on` }).click();
    await options.getByText("Protection updated.").waitFor();
    await disable.click();
    try {
      await options
        .getByRole("button", { name: `Enable ${fixture}` })
        .waitFor();
    } catch (error) {
      throw Error(
        `Management toggle failed: ${await options.getByRole("alert").allTextContents()}`,
        { cause: error },
      );
    }
    await options.getByRole("button", { name: "Preview", exact: true }).click();
    await options
      .getByRole("listitem")
      .filter({ hasText: `Enable ${fixture}` })
      .waitFor();
    await options.getByRole("button", { name: "Apply changes" }).click();
    await disable.waitFor();
    await options.getByRole("button", { name: "Undo last change" }).click();
    await options.getByRole("button", { name: "Restore extensions" }).click();
    await options.getByRole("button", { name: `Enable ${fixture}` }).waitFor();
    const screenshots = process.env.MODS_ROADMAP_SCREENSHOTS;
    if (screenshots) {
      await fs.mkdir(screenshots, { recursive: true });
      await options.screenshot({
        path: path.join(screenshots, "extension-manager.png"),
      });
      await options.setViewportSize({ width: 560, height: 840 });
      await options.screenshot({
        path: path.join(screenshots, "extension-manager-narrow.png"),
      });
      await options.setViewportSize({ width: 1260, height: 900 });
    }

    await options.goto(origin + "/options.html#Extension%20ZIP%20export");
    const files = {
      "wrapper/manifest.json": strToU8(
        JSON.stringify({
          name: "__MSG_title__",
          version: "5.4.3",
          default_locale: "en",
        }),
      ),
      "wrapper/_locales/en/messages.json": strToU8(
        '{"title":{"message":"Fixture Store Name"}}',
      ),
      "wrapper/asset.js": strToU8("void 0;"),
    };
    const crx = Buffer.alloc(12);
    crx.write("Cr24");
    crx.writeUInt32LE(3, 4);
    const [download] = await Promise.all([
      options.waitForEvent("download"),
      options.getByLabel("Local CRX or ZIP").setInputFiles({
        name: "input.crx",
        mimeType: "application/x-chrome-extension",
        buffer: Buffer.concat([crx, zipSync(files)]),
      }),
    ]);
    assert.equal(download.suggestedFilename(), "fixture-store-name-v5.4.3.zip");
    const exported = unzipSync(await fs.readFile(await download.path()));
    assert.deepEqual(Object.keys(exported).sort(), [
      "_locales/en/messages.json",
      "asset.js",
      "manifest.json",
    ]);
    await options.getByLabel("Local CRX or ZIP").setInputFiles({
      name: "invalid.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(zipSync({ "../manifest.json": strToU8("{}") })),
    });
    await options
      .getByRole("alert")
      .filter({ hasText: /unsafe/ })
      .waitFor();
    if (process.env.MODS_VERIFY_STORE_DOWNLOAD === "1") {
      await options
        .getByLabel("Chrome Web Store URL")
        .fill(
          "https://chromewebstore.google.com/detail/dark-reader/eimadpbcbfnmbkopoojfekhnkhdbieeh",
        );
      const [published] = await Promise.all([
        options.waitForEvent("download", { timeout: 50000 }),
        options.getByRole("button", { name: "Download versioned ZIP" }).click(),
      ]).catch(async (error) => {
        throw Error(
          `Store download failed: ${await options.getByRole("alert").allTextContents()}`,
          { cause: error },
        );
      });
      assert.match(published.suggestedFilename(), /^dark-reader-v[\d.]+\.zip$/);
      assert(
        unzipSync(await fs.readFile(await published.path()))["manifest.json"],
      );
      console.log("Downloaded and repacked the published Dark Reader CRX.");
    }
    console.log(
      "Extension manager changed and restored a fixture. ZIP export validated a localized CRX and rejected traversal.",
    );
  } finally {
    await context?.close();
    await fs.rm(temporary, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
