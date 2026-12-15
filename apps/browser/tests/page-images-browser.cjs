const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { createServer } = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const sharp = require("sharp");

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-page-images-"));
  const assets = new Map();
  for (const [name, color, width] of [
    ["first", "#a8526a", 480],
    ["background", "#2c8d7e", 660],
    ["last", "#416ab4", 540],
  ]) {
    assets.set(
      "/" + name + ".png",
      await sharp({
        create: { width, height: 320, channels: 3, background: color },
      })
        .png()
        .toBuffer(),
    );
  }
  const server = createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><title>Gallery fixture</title><img src="/first.png" alt="First scene">
        <img src="/first.png" alt="Duplicate">
        <div style="height:300px;background-image:url('/background.png')"></div>
        <div style="height:2000px"></div><img src="/last.png" alt="Below the fold" loading="lazy">
        <div contenteditable role="textbox" aria-label="Paste target"></div>
        <script>document.addEventListener("paste", (event) => {
          const html = event.clipboardData.getData("text/html");
          const images = [...new DOMParser().parseFromString(html, "text/html").images];
          window.pasted = { sources: images.map(image => image.getAttribute("src")), files: [...event.clipboardData.files].map(file => file.type) };
          event.preventDefault();
        });</script>`);
    } else if (assets.has(req.url)) {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(assets.get(req.url));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let context;
  try {
    const extension = path.resolve(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
    );
    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        args: [
          "--enable-unsafe-extension-debugging",
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    context.setDefaultTimeout(8_000);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const base = "chrome-extension://" + new URL(worker.url()).hostname;
    const sourceUrl = `http://127.0.0.1:${server.address().port}/`;
    const source = context.pages()[0];
    await source.goto(sourceUrl);
    const popup = await context.newPage();
    await popup.goto(base + "/popup.html");
    await popup
      .getByRole("button", { name: "Command palette", exact: true })
      .click();
    await popup
      .getByRole("combobox", { name: "Search Browser Mods" })
      .fill("page images");
    await popup.getByRole("option", { name: /Page images/ }).waitFor();
    // Perform the toolbar action so Chrome grants activeTab to the real source tab.
    const cdp = await context.browser().newBrowserCDPSession();
    await source.bringToFront();
    const { targetInfos } = await cdp.send("Target.getTargets", {
      filter: [{ type: "tab" }],
    });
    const targetInfo = targetInfos.find(({ url }) => url === sourceUrl);
    assert.ok(targetInfo);
    await cdp.send("Extensions.triggerAction", {
      targetId: targetInfo.targetId,
      id: new URL(worker.url()).hostname,
    });
    const galleryOpened = context.waitForEvent("page");
    const reply = await popup.evaluate(() =>
      chrome.runtime.sendMessage({
        target: "background",
        type: "run-command",
        command: "page-images",
      }),
    );
    assert.deepEqual(reply, { ok: true });
    const gallery = await galleryOpened;
    await gallery.getByRole("heading", { name: "Page images" }).waitFor();
    const grid = gallery.getByRole("list", { name: "Images from the page" });
    await grid.getByRole("listitem").nth(2).waitFor();
    assert.equal(await grid.getByRole("listitem").count(), 3);
    assert.match(
      await grid.innerText(),
      /First scene[\s\S]*background\.png[\s\S]*Below the fold/,
    );
    await gallery.getByRole("button", { name: "Preview First scene" }).click();
    await gallery.getByRole("dialog", { name: "First scene" }).waitFor();
    await gallery.keyboard.press("Escape");
    await gallery.getByRole("dialog").waitFor({ state: "hidden" });
    await gallery
      .getByRole("button", { name: "Select First scene" })
      .press("Space");
    await gallery
      .getByRole("button", { name: "Select Below the fold" })
      .click({ modifiers: ["Shift"] });
    assert.match(
      await gallery.locator(".image-count").innerText(),
      /3 selected/,
    );

    async function paste() {
      await source.bringToFront();
      await source.evaluate(() => {
        window.pasted = undefined;
      });
      await source
        .getByRole("textbox", { name: "Paste target" })
        .press("Control+V");
      await source.waitForFunction(() => window.pasted);
      return source.evaluate(() => window.pasted);
    }
    await gallery.getByRole("button", { name: "Copy selected" }).click();
    await gallery.getByText("Copied 3 images.", { exact: true }).waitFor();
    const rich = await paste();
    assert.equal(rich.sources.length, 3);
    if (rich.sources.every((src) => src.startsWith("data:image/png;base64,"))) {
      for (const [index, asset] of [...assets.values()].entries())
        assert.deepEqual(
          Buffer.from(rich.sources[index].split(",")[1], "base64"),
          asset,
        );
    } else {
      assert.fail("Clipboard did not preserve inline images.");
    }
    await gallery.bringToFront();
    await gallery
      .getByRole("button", { name: "Copy as contact sheet" })
      .click();
    await gallery
      .getByText("Copied 3 images as a contact sheet.", { exact: true })
      .waitFor();
    assert.deepEqual((await paste()).files, ["image/png"]);
    await gallery.bringToFront();
    if (process.env.MODS_PAGE_IMAGES_SCREENSHOT) {
      await gallery.screenshot({
        path: process.env.MODS_PAGE_IMAGES_SCREENSHOT,
      });
      await gallery.setViewportSize({ width: 440, height: 800 });
      await gallery.screenshot({
        path: process.env.MODS_PAGE_IMAGES_SCREENSHOT.replace(
          /\.png$/,
          "-narrow.png",
        ),
      });
    }
    assert.equal(
      await gallery.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await gallery.getByRole("button", { name: "Copy First scene" }).click();
    await gallery.getByText("Copied 1 image.", { exact: true }).waitFor();
    assert.deepEqual((await paste()).files, ["image/png"]);
    console.log(
      "Packaged page-image gallery, keyboard selection and real clipboard paste passed.",
    );
  } finally {
    await context?.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
