const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const profile = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-middle-search-"),
  );
  const extension = path.join(profile, "extension");
  await fs.cp(".output/chrome-mv3", extension, { recursive: true });
  const manifestPath = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  manifest.host_permissions = ["http://*/*", "https://*/*"];
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    if (request.url.startsWith("/results")) {
      response.end("<title>Results</title>");
      return;
    }
    response.end(`<p>tea & toast</p><a href="/native">Native link</a>
      <input type="password" value="private" aria-label="Password">
      ${request.url === "/" ? `<iframe src="http://localhost:${server.address().port}/frame"></iframe>` : ""}`);
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
    });
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const source = await context.newPage();
    await source.goto(base + "/");
    const options = await context.newPage();
    await options.goto(
      `chrome-extension://${new URL(worker.url()).host}/options.html#Middle-click%20search`,
    );
    const toggle = options.getByRole("checkbox", {
      name: "Enable middle-click search",
    });
    const active = (enabled) =>
      options.waitForFunction(
        async (enabled) =>
          !!(
            await chrome.storage.local.get("mods.middleClickSearch.active.v1")
          )["mods.middleClickSearch.active.v1"] === enabled,
        enabled,
      );
    const registration = () =>
      worker.evaluate(() =>
        chrome.scripting.getRegisteredContentScripts({
          ids: ["browser-mods-middle-click-search"],
        }),
      );
    await toggle.waitFor();
    assert.equal(await toggle.isChecked(), false);
    assert.equal((await registration()).length, 0);
    await options.getByRole("combobox", { name: "Search engine" }).click();
    await options.getByRole("option", { name: "Custom search URL" }).click();
    await options.getByLabel("Custom search URL").fill(base + "/results?q=%s");
    await options.getByRole("button", { name: "Save search URL" }).click();
    await toggle.click();
    await active(true);
    await toggle.and(options.locator('[aria-checked="true"]')).waitFor();
    assert.equal((await registration())[0].allFrames, true);
    // Revisit the pre-existing tab after enabling, without refreshing it.
    await source.bringToFront();
    const select = async (text) => {
      await text.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
    };
    const target = base + "/results?q=tea%20%26%20toast";
    const click = async (text, modifiers = [], expected = target) => {
      await select(text);
      const opened = context.waitForEvent("page");
      await text.click({ button: "middle", modifiers });
      const tab = await opened;
      await tab.waitForURL(expected);
      return tab;
    };
    const selected = source.getByText("tea & toast", { exact: true });
    const result = await click(selected);
    assert.equal(
      await worker.evaluate(
        async () =>
          (
            await chrome.tabs.query({ active: true, lastFocusedWindow: true })
          )[0].url,
      ),
      target,
    );
    await result.close();
    await source.bringToFront();
    const frame = source.frameLocator("iframe");
    const frameResult = await click(
      frame.getByText("tea & toast", { exact: true }),
      ["Control"],
    );
    assert.equal(
      await worker.evaluate(
        async () =>
          (
            await chrome.tabs.query({ active: true, lastFocusedWindow: true })
          )[0].url,
      ),
      base + "/",
    );
    await frameResult.close();

    await select(selected);
    const native = context.waitForEvent("page");
    await source
      .getByRole("link", { name: "Native link" })
      .click({ button: "middle" });
    const originalLink = await native;
    await originalLink.waitForURL(base + "/native");
    await originalLink.close();
    const password = source.getByLabel("Password");
    await password.selectText();
    await password.click({ button: "middle" });
    assert.equal(
      context.pages().some((page) => page.url().startsWith(base + "/results")),
      false,
    );

    await options.bringToFront();
    const add = options.getByRole("button", { name: "Add site rule" });
    const choose = async (field, label) => {
      await options.getByRole("combobox", { name: field, exact: true }).click();
      await options.getByRole("option", { name: label, exact: true }).click();
    };
    await add.click();
    await options
      .getByLabel("Matching domain", { exact: true })
      .fill("127.0.0.1");
    await choose("Middle-click behavior", "Keep the current tab active");
    await choose("Site search engine", "Custom search URL");
    await options
      .getByLabel("Site search URL", { exact: true })
      .fill(base + "/results?site=%s");
    await options.getByRole("button", { name: "Save site rule" }).click();
    await add.waitFor();
    await source.bringToFront();
    const override = await click(
      selected,
      [],
      base + "/results?site=tea%20%26%20toast",
    );
    assert.equal(
      await worker.evaluate(
        async () =>
          (
            await chrome.tabs.query({ active: true, lastFocusedWindow: true })
          )[0].url,
      ),
      base + "/",
    );
    await override.close();

    await options.bringToFront();
    await add.click();
    await choose("Middle-click rule match type", "Exact URL");
    await options.getByLabel("Page URL", { exact: true }).fill(base + "/");
    await choose(
      "Middle-click behavior",
      "Use the site's middle-click behavior",
    );
    await options.getByRole("button", { name: "Save site rule" }).click();
    await add.waitFor();
    await source.bringToFront();
    await select(selected);
    await source.evaluate(() => {
      window.addEventListener(
        "mousedown",
        (event) => {
          document.body.dataset.siteRulePrevents = String(
            event.defaultPrevented,
          );
        },
        { once: true },
      );
    });
    await selected.click({ button: "middle" });
    assert.equal(
      await source.locator("body").getAttribute("data-site-rule-prevents"),
      "false",
    );

    await options.bringToFront();
    await toggle.click();
    await active(false);
    await toggle.and(options.locator('[aria-checked="false"]')).waitFor();
    assert.equal((await registration()).length, 0);
    await source.bringToFront();
    await select(selected);
    await source.evaluate(() => {
      window.addEventListener(
        "mousedown",
        (event) => {
          document.body.dataset.middleClickPrevented = String(
            event.defaultPrevented,
          );
        },
        { once: true },
      );
    });
    await selected.click({ button: "middle" });
    assert.equal(
      await source.locator("body").getAttribute("data-middle-click-prevented"),
      "false",
    );
    assert.equal(
      context.pages().some((page) => page.url().startsWith(base + "/results")),
      false,
    );
    console.log(
      "PASS middle-click search, matching frames, focus reversal, native links, passwords, site-rule precedence and teardown",
    );
  } finally {
    await context?.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
