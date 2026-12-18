const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
(async () => {
  const profile = await fs.mkdtemp(
    path.join(os.tmpdir(), "assistant-options-"),
  );
  const extension = path.join(profile, "ext");
  await fs.cp(
    path.resolve(process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3"),
    extension,
    {
      recursive: true,
    },
  );
  const manifest = require(path.join(extension, "manifest.json"));
  assert(manifest.optional_permissions.includes("history"));
  manifest.optional_permissions = manifest.optional_permissions.filter(
    (p) => p !== "history",
  );
  manifest.permissions.push("history");
  await fs.writeFile(
    path.join(extension, "manifest.json"),
    JSON.stringify(manifest),
  );
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
    });
    context.setDefaultTimeout(6000);
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const origin = "chrome-extension://" + new URL(worker.url()).host;
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    await page.goto(origin + "/options.html#AI%20Assistant");
    const tool = page.getByRole("checkbox", { name: "Enable history_search" });
    await tool.waitFor();
    const originalSize = page.viewportSize();
    await page.setViewportSize({ width: 360, height: 680 });
    const tools = page.getByRole("region", {
      name: "Browser tool permissions",
    });
    await tools.focus();
    await tools.evaluate((region) =>
      region.scrollIntoView({ block: "center" }),
    );
    const panelHeight = await tools.evaluate((region) => region.clientHeight);
    assert(panelHeight > 0 && panelHeight <= 340);
    await page.keyboard.press("End");
    await page.waitForFunction(() => {
      const region = document.querySelector(
        '[aria-label="Browser tool permissions"]',
      );
      return (
        region.scrollTop > 0 &&
        region.scrollTop + region.clientHeight >= region.scrollHeight - 1
      );
    });
    assert.equal(
      await tools.evaluate((region) => region.clientHeight),
      panelHeight,
    );
    await page.keyboard.press("Home");
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="Browser tool permissions"]')
          .scrollTop === 0,
    );
    if (process.env.MODS_TOOL_LIST_SCREENSHOT)
      await page.screenshot({ path: process.env.MODS_TOOL_LIST_SCREENSHOT });
    // Filtering should leave the surrounding settings in place even at zero results.
    const search = page.getByLabel("Search tools", { exact: true });
    await search.fill("history_search");
    await tool.waitFor();
    assert.equal(
      await tools.evaluate((region) => region.clientHeight),
      panelHeight,
    );
    await search.fill("no-matching-tool-123");
    await tools.getByText("No matching tools.").waitFor();
    assert.equal(
      await tools.evaluate((region) => region.clientHeight),
      panelHeight,
    );
    await search.fill("");
    await page.setViewportSize(originalSize);
    assert.equal(await tool.getAttribute("aria-checked"), "false");
    await tool.click();
    await page
      .getByText("Read only · Enabled in All tabs", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: /history_search/ }).click();
    const raw = page.locator("pre[aria-label='history_search JSON']");
    assert.equal(
      JSON.parse(await raw.innerText()).parameters.properties.query.type,
      "string",
    );
    assert(await raw.locator(".json-key").count());
    if (process.env.REVIEW22)
      await page.screenshot({ path: "/tmp/assistant22.png" });
    await page.getByText(/System prompt · Built/).click();
    const prompt = page.getByLabel("Prompt text");
    assert.match(await prompt.inputValue(), /\{\{context\}\}/);
    await prompt.fill("Use plain English.");
    await page.getByText("Save prompt", { exact: true }).click();
    await page.getByText(/System prompt · Custom/).waitFor();
    await page.reload();
    await page.getByText(/System prompt · Custom/).click();
    assert.equal(await prompt.inputValue(), "Use plain English.");
    await page.getByText("Restore built-in").click();
    await page.getByText(/System prompt · Built/).waitFor();
    await tool.click();
    await page
      .locator('[aria-label="Enable history_search"][aria-checked=false]')
      .waitFor();
    await worker.evaluate(async () => {
      await chrome.history.addUrl({
        url: "https://screenshot.fixture.invalid/example?private=yes#hidden",
      });
    });
    await page.goto(origin + "/options.html#Command%20palette");
    await page.getByRole("checkbox", { name: "History", exact: true }).click();
    await page
      .getByText("History search is local.", { exact: false })
      .waitFor();
    await page.getByLabel("History weight").click();
    await page.getByRole("option", { name: "Weight 10", exact: true }).click();
    await page.getByLabel("History weight").getByText("Weight 10").waitFor();
    if (process.env.REVIEW22)
      await page.screenshot({ path: "/tmp/palette22.png" });
    await worker.evaluate(() =>
      chrome.storage.session.set({ "mods.palette.open": true }),
    );
    const palette = await context.newPage();
    await palette.goto(origin + "/popup.html");
    await palette
      .getByRole("combobox", { name: "Search Browser Mods" })
      .fill("screenshot");
    const match = palette.getByRole("option", { name: /fixture.invalid/ });
    await match.waitFor();
    assert.doesNotMatch(await match.innerText(), /private|hidden/);
    assert.match(
      await palette.getByRole("option").first().innerText(),
      /fixture.invalid/,
    );
    await page.getByLabel("History weight").click();
    await page.getByRole("option", { name: "Weight 1", exact: true }).click();
    await palette
      .getByRole("option")
      .first()
      .filter({ hasNotText: /fixture.invalid/ })
      .waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
