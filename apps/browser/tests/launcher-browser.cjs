const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mods-launcher-"));
  const extension = path.join(profile, "extension");
  await fs.cp(
    process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
    extension,
    { recursive: true },
  );
  // Grant just the disposable origin, because headless action gestures can
  // leave an unobservable native popup focused alongside the test popup.
  const manifestPath = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  manifest.host_permissions = ["http://127.0.0.1/*"];
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  const preview = await fs.readFile(
    path.join(__dirname, "fixtures/workspace-preview.html"),
  );
  const server = http.createServer((request, response) => {
    if (request.url === "/preview") response.end(preview);
    else
      response.end(
        '<title>Launcher fixture</title><button id="previous">Previous focus</button>',
      );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;
    const controls = await context.newPage();
    await controls.goto(`chrome-extension://${id}/options.html`);
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.bringToFront();
    await page.locator("#previous").focus();
    const launch = () =>
      controls.evaluate(() =>
        chrome.runtime.sendMessage({
          target: "background",
          type: "run-command",
          command: "open-palette",
        }),
      );
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    const paletteButton = popup.getByRole("button", {
      name: "Command palette",
    });
    await paletteButton.waitFor();
    await page.bringToFront();
    await paletteButton.evaluate((button) => button.click());
    let frame;
    for (let i = 0; i < 80; i++) {
      frame = page.frames().find((f) => f.url().includes("/launcher.html"));
      if (frame) break;
      await page.waitForTimeout(25);
    }
    assert.ok(frame, "centered iframe attached");
    await frame.locator("#search").waitFor();
    await frame.locator("#search").waitFor({ state: "visible" });
    await page.bringToFront();
    await frame
      .waitForFunction(
        () => document.activeElement?.id === "search" && document.hasFocus(),
        undefined,
        { timeout: 6_000 },
      )
      .catch(async (error) => {
        const state = await frame.evaluate(() => ({
          active: document.activeElement?.outerHTML.slice(0, 150),
          focused: document.hasFocus(),
        }));
        throw Error(
          "The search field did not receive focus " + JSON.stringify(state),
          { cause: error },
        );
      });
    const bounds = await frame.locator("body").boundingBox();
    const viewport = page.viewportSize();
    assert.ok(bounds && viewport);
    assert.ok(Math.abs(bounds.x + bounds.width / 2 - viewport.width / 2) < 3);
    assert.ok(Math.abs(bounds.y + bounds.height / 2 - viewport.height / 2) < 3);
    const paletteInput = frame.locator("#search");
    await paletteInput.fill("playback");
    await frame
      .getByRole("option", { name: "Increase playback speed" })
      .waitFor();
    // Playwright delivers Ctrl+N directly. Native Chrome can consume it first.
    for (const modifier of ["Alt", "Control"]) {
      for (const [letter, index] of [
        ["n", 1],
        ["p", 0],
      ]) {
        await page.keyboard.press(modifier + "+" + letter);
        assert.equal(
          await paletteInput.getAttribute("aria-activedescendant"),
          "result-" + index,
        );
        assert.equal(await paletteInput.inputValue(), "playback");
      }
    }
    await page.keyboard.press("Control+Alt+n");
    assert.equal(
      await paletteInput.getAttribute("aria-activedescendant"),
      "result-0",
    );
    await frame.locator("#search").fill("duplicate");
    await frame.getByRole("option", { name: /^Duplicate tab/ }).waitFor();
    await frame
      .getByRole("option", { name: /^Review duplicate tabs/ })
      .waitFor();
    assert.equal(await frame.getByRole("option").count(), 2);
    await frame.locator("#search").fill("darkreader");
    await frame.getByRole("option", { name: /^Dark mode/ }).waitFor();
    await frame.locator("#search").fill("duplicate");
    if (process.env.MODS_UI_ARTIFACTS)
      await page.screenshot({
        path: path.join(process.env.MODS_UI_ARTIFACTS, "palette.png"),
      });
    await frame.locator("#search").fill("");
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => !document.getElementById("browser-mods-launcher"),
    );
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "previous",
    );
    const launchStarted = performance.now();
    assert.equal((await launch()).ok, true);
    console.log(
      `Authorized palette launch: ${Math.round(performance.now() - launchStarted)} ms`,
    );
    await page.waitForFunction(
      () => !!document.getElementById("browser-mods-launcher"),
    );
    await launch();
    await page.waitForFunction(
      () => !document.getElementById("browser-mods-launcher"),
    );
    const base = `http://127.0.0.1:${server.address().port}`;
    const urls = [base + "/group-first", base + "/group-second"];
    const [first, second] = await Promise.all([
      context.newPage(),
      context.newPage(),
    ]);
    await Promise.all([first.goto(urls[0]), second.goto(urls[1])]);
    const newGroup = await worker.evaluate(async (addresses) => {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const tabIds = addresses.map((url) => tabs.find((t) => t.url === url).id);
      await chrome.tabs.move(tabIds, { index: -1 });
      const id = await chrome.tabs.group({ tabIds });
      await chrome.tabGroups.update(id, {
        title: "Research reading",
        color: "purple",
      });
      return id;
    }, urls);
    await page.bringToFront();
    async function searchPalette(query) {
      assert.equal((await launch()).ok, true);
      const results = page
        .frames()
        .find((f) => f.url().includes("/launcher.html"));
      assert.ok(results);
      await results.locator("#search").fill(query);
      return results;
    }
    for (const count of [1, 0]) {
      const panelAction = await searchPalette("Toggle Browser Mods side panel");
      await panelAction
        .getByRole("option", { name: /Toggle Browser Mods side panel/ })
        .click({ timeout: 4000 });
      await page.waitForTimeout(700);
      assert.equal(
        await worker.evaluate(
          async () =>
            (await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }))
              .length,
        ),
        count,
      );
      await page.bringToFront();
    }
    const live = await searchPalette("find tab groups");
    await live.getByRole("option", { name: /^Find tab groups/ }).click();
    await live
      .getByRole("option", { name: /^Save tab group Research reading/ })
      .click();
    await live
      .getByRole("status")
      .getByText("Group saved on this device.")
      .waitFor();
    await live
      .getByRole("option", { name: /^Save tab group Research reading/ })
      .click();
    await live
      .getByRole("status")
      .getByText("This group is already saved.")
      .waitFor();
    await live.getByRole("button", { name: "Close command palette" }).click();
    await Promise.all([first.close(), second.close()]);
    assert.equal(
      await worker.evaluate(
        async () => (await chrome.tabGroups.query({})).length,
      ),
      0,
    );

    const saved = await searchPalette("saved tab groups");
    await saved.getByRole("option", { name: /^Saved tab groups/ }).click();
    await saved.locator("#search").fill("reading");
    await saved
      .getByRole("option", { name: /^Reopen Research reading/ })
      .waitFor();
    await page.setViewportSize({ width: 420, height: 620 });
    const narrow = await saved.locator("body").boundingBox();
    assert.ok(narrow && narrow.width < 420);
    if (process.env.MODS_UI_ARTIFACTS)
      await page.screenshot({
        path: path.join(process.env.MODS_UI_ARTIFACTS, "saved-groups.png"),
      });
    await saved
      .getByRole("option", { name: /^Reopen Research reading/ })
      .click();
    await page.waitForFunction(
      () => !document.getElementById("browser-mods-launcher"),
    );
    const restored = await worker.evaluate(async () => {
      const [group] = await chrome.tabGroups.query({
        title: "Research reading",
      });
      const tabs = await chrome.tabs.query({ groupId: group.id });
      return {
        id: group.id,
        color: group.color,
        urls: tabs.map((tab) => tab.pendingUrl || tab.url),
      };
    });
    assert.notEqual(restored.id, newGroup);
    assert.equal(restored.color, "purple");
    assert.deepEqual(restored.urls, urls);
    await page.bringToFront();
    const remove = await searchPalette("saved tab groups");
    await remove.getByRole("option", { name: /^Saved tab groups/ }).click();
    await remove
      .getByRole("option", { name: /^Remove saved Research reading/ })
      .click();
    await remove
      .getByRole("status")
      .getByText("Saved group removed.")
      .waitFor();
    assert.equal(
      await worker.evaluate(
        async () => (await chrome.tabGroups.query({})).length,
      ),
      1,
    );
    await remove.getByRole("button", { name: "Close command palette" }).click();

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(base + "/preview");
    await page.locator("#example").evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      getSelection().addRange(range);
    });
    await page.getByRole("button", { name: "Search selection" }).waitFor();
    await page.getByRole("button", { name: "Search selection" }).click();
    await page
      .getByRole("status")
      .getByText(/Search preview for/)
      .waitFor();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Search selection" })
      .waitFor({ state: "hidden" });
    for (const [triggerName, dialogName, image] of [
      ["Save to folder", "Save to folder", "folder-picker.png"],
      ["Find duplicate tabs", "Review duplicate tabs", "duplicate-review.png"],
    ]) {
      const trigger = page.getByRole("button", {
        name: triggerName,
        exact: true,
      });
      await trigger.click();
      const task = page.getByRole("dialog", { name: dialogName });
      await task.waitFor();
      if (process.env.MODS_UI_ARTIFACTS)
        await page.screenshot({
          path: path.join(process.env.MODS_UI_ARTIFACTS, image),
        });
      await page.keyboard.press("Escape");
      await task.waitFor({ state: "hidden" });
      assert.equal(
        await trigger.evaluate((el) => el === document.activeElement),
        true,
      );
    }
    console.log(
      "PASS centered launcher handshake, scoped search, Escape, focus restoration, repeat invocation cleanup, and in-page workflow previews",
    );
  } finally {
    await context.close();
    server.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
