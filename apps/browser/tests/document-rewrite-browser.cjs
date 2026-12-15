const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { gzipSync } = require("node:zlib");

(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mods-rewrite-"));
  const extension = path.join(directory, "extension");
  const source = 'window.fixtureValue = "ran";\nwindow.fixtureMore = true;';
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    const duplicate = request.url.includes("duplicate")
      ? `<script>${source}</script>`
      : "";
    const script = request.url.includes("crlf")
      ? source.replaceAll("\n", "\r\n")
      : source;
    const html = `<!doctype html><title>Rewrite fixture</title><script>${script}</script>${duplicate}<script>window.otherValue = "preserved";</script><main>Ready</main>`;
    if (request.url.includes("gzip")) {
      const compressed = gzipSync(html);
      response.setHeader("Content-Encoding", "gzip");
      response.setHeader("Content-Length", compressed.length);
      response.end(compressed);
    } else response.end(html);
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    const manifestFile = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
    manifest.host_permissions = ["http://*/*", "https://*/*"];
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
    context = await chromium.launchPersistentContext(
      path.join(directory, "profile"),
      {
        channel: "chromium",
        headless: true,
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    context.setDefaultTimeout(10000);
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const page = await context.newPage();
    await page.goto(base + "/fixture");
    assert.equal(await page.evaluate(() => window.fixtureValue), "ran");
    const [tab] = await worker.evaluate(
      (url) => chrome.tabs.query({ url }),
      base + "/fixture",
    );
    const options = await context.newPage();
    await options.goto(
      `chrome-extension://${new URL(worker.url()).host}/options.html#Page%20rules`,
    );
    await options
      .getByRole("button", { name: "Add rule", exact: true })
      .click();
    await options.getByLabel("Rule name").fill("Remove fixture script");
    await options.getByRole("combobox", { name: "Rule action" }).click();
    await options
      .getByRole("option", {
        name: "Remove text from the document",
        exact: true,
      })
      .click();
    await options.getByLabel("Matching page URL").fill(base + "/fixture");
    await options.getByLabel("Exact document text to remove").fill(source);
    if (process.env.BROWSER_MODS_REWRITE_SCREENSHOT) {
      await options.screenshot({
        path: process.env.BROWSER_MODS_REWRITE_SCREENSHOT,
      });
      await options.setViewportSize({ width: 390, height: 900 });
      await options.screenshot({
        path: process.env.BROWSER_MODS_REWRITE_SCREENSHOT + ".narrow.png",
      });
      await options.setViewportSize({ width: 1280, height: 720 });
    }
    await options
      .getByRole("button", { name: "Save rule", exact: true })
      .click();
    await options
      .getByRole("status")
      .filter({ hasText: "Page rule saved." })
      .waitFor();
    await options.waitForFunction(
      async (url) =>
        (await chrome.debugger.getTargets()).some(
          (target) => target.url === url && target.attached,
        ),
      base + "/fixture",
    );
    await page.reload();
    assert.equal(await page.evaluate(() => window.fixtureValue), undefined);
    assert.equal(await page.evaluate(() => window.otherValue), "preserved");
    await page.goto(base + "/fixture/crlf");
    assert.equal(await page.evaluate(() => window.fixtureValue), undefined);
    assert.equal(await page.evaluate(() => window.otherValue), "preserved");
    await page.goto(base + "/fixture/gzip");
    assert.equal(await page.evaluate(() => window.fixtureValue), undefined);
    assert.equal(await page.evaluate(() => window.otherValue), "preserved");
    await page.goto(base + "/fixture/duplicate");
    assert.equal(await page.evaluate(() => window.fixtureValue), "ran");
    await options
      .getByRole("button", { name: "Turn off", exact: true })
      .click();
    await options.waitForFunction(
      async (url) =>
        !(await chrome.debugger.getTargets()).some(
          (target) => target.url === url && target.attached,
        ),
      base + "/fixture/duplicate",
    );
    await page.goto(base + "/fixture");
    assert.equal(await page.evaluate(() => window.fixtureValue), "ran");
    await options.getByRole("button", { name: "Edit", exact: true }).click();
    await options
      .getByRole("checkbox", { name: "Only when I reload with rules" })
      .click();
    await options
      .getByRole("checkbox", { name: "Enabled", exact: true })
      .click();
    await options
      .getByRole("button", { name: "Save rule", exact: true })
      .click();
    await options.getByText("On demand", { exact: false }).waitFor();
    const url = new URL(options.url());
    url.searchParams.set("sourceTab", String(tab.id));
    url.hash = encodeURIComponent("Page rules|page-scripts");
    await options.goto(url.href);
    const reload = options.getByRole("button", { name: "Reload with rules" });
    await reload.waitFor();
    await page.reload();
    assert.equal(await page.evaluate(() => window.fixtureValue), "ran");
    await Promise.all([page.waitForNavigation(), reload.click()]);
    assert.equal(await page.evaluate(() => window.fixtureValue), undefined);
    assert.equal(await page.evaluate(() => window.otherValue), "preserved");
    await options.waitForFunction(
      async (id) =>
        (await chrome.debugger.getTargets()).some(
          (target) => target.tabId === id && !target.attached,
        ),
      tab.id,
    );
    await page.reload();
    assert.equal(await page.evaluate(() => window.fixtureValue), "ran");
    await Promise.all([page.waitForNavigation(), reload.click()]);
    assert.equal(await page.evaluate(() => window.fixtureValue), undefined);
    console.log("Document rewrite browser checks passed.");
  } finally {
    await context?.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
