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
    const previewTab = await context.newPage();
    await previewTab.goto(page.url() + "/preview-tab");
    const originTab = await context.newPage();
    await originTab.goto(page.url() + "/origin-tab");
    await originTab.bringToFront();
    const walk = (command) =>
      controls.evaluate(
        (command) =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "run-command",
            command,
          }),
        command,
      );
    // Slot 2 works on a non-provider page without a permanent page listener.
    await page.bringToFront();
    assert.equal((await walk("chat-history-2")).ok, true);
    const history = page
      .frames()
      .find((f) => f.url().includes("/launcher.html"));
    assert.ok(history);
    const field = history.getByRole("combobox", {
      name: "Search ChatGPT history",
    });
    await field.waitFor({ timeout: 4000 });
    await history.getByRole("button", { name: "Pinned", exact: true }).click();
    assert.equal(
      await history
        .getByRole("button", { name: "ChatGPT search", exact: true })
        .count(),
      0,
    );
    await field.press("Escape");
    await page
      .locator("#browser-mods-launcher")
      .waitFor({ state: "detached", timeout: 3000 });
    await originTab.bringToFront();
    const cursor = () =>
      controls.evaluate(
        async () =>
          (await chrome.storage.session.get("tabHistoryWalk")).tabHistoryWalk,
      );
    assert.equal((await walk("walk-recent-tabs")).ok, true);
    await previewTab.waitForFunction(() => !document.hidden);
    await previewTab.evaluate(() => document.querySelector("button").click());
    await previewTab.keyboard.press("Alt");
    assert.ok(
      await cursor(),
      "scripted clicks and modifier keys preserve the walk",
    );
    await previewTab.locator("button").click();
    await controls.waitForFunction(
      async () =>
        !(await chrome.storage.session.get("tabHistoryWalk")).tabHistoryWalk,
      null,
      { timeout: 1200 },
    );
    assert.equal((await walk("walk-recent-tabs")).ok, true);
    await originTab.waitForFunction(() => !document.hidden, null, {
      timeout: 1500,
    });
    assert.equal((await walk("walk-recent-tabs-forward")).ok, true);
    await previewTab.waitForFunction(() => !document.hidden, null, {
      timeout: 1500,
    });
    await previewTab.keyboard.press("x");
    await controls.waitForFunction(
      async () =>
        !(await chrome.storage.session.get("tabHistoryWalk")).tabHistoryWalk,
      null,
      { timeout: 1200 },
    );
    await originTab.close();
    await previewTab.close();
    await page.bringToFront();
    const popup = await context.newPage();
    // Chrome surfaces that disallow an overlay receive the same search in
    // the toolbar popup. Consume the pending scope only once.
    await controls.evaluate(() =>
      chrome.storage.session.set({ "mods.palette.open": "history-search" }),
    );
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup
      .getByRole("combobox", { name: "Search ChatGPT history" })
      .waitFor({ timeout: 4000 });
    await popup.getByRole("button", { name: "Projects", exact: true }).click();
    assert.equal(
      await popup
        .getByRole("button", { name: "ChatGPT search", exact: true })
        .count(),
      0,
    );
    await popup.reload();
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
    await page
      .locator("#browser-mods-launcher")
      .evaluate((host) => host.remove());
    assert.equal((await launch()).ok, true);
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
    const savedValue = (key) =>
      worker.evaluate(
        async (name) => (await chrome.storage.local.get(name))[name],
        key,
      );
    async function chooseRule(query, label) {
      const panel = await searchPalette(query);
      const choice = panel.getByRole("option", { name: label });
      await choice.waitFor({ timeout: 4000 });
      assert.match(await choice.innerText(), /127\.0\.0\.1/);
      if (query === "exclude" && process.env.MODS_UI_ARTIFACTS)
        await page.screenshot({
          path: path.join(process.env.MODS_UI_ARTIFACTS, "exclude.png"),
        });
      if (query === "exclude") {
        assert.match(
          await panel.getByRole("option").first().innerText(),
          label,
        );
        await panel.locator("#search").press("Enter");
      } else await choice.click();
      await page
        .locator("#browser-mods-launcher")
        .waitFor({ state: "detached", timeout: 4000 });
    }
    await chooseRule("exclude", /^Exclude this site from dark mode/);
    assert.deepEqual(await savedValue("mods.autoDark.excluded"), ["127.0.0.1"]);
    await chooseRule("include dark reader", /^Include this site in dark mode/);
    assert.deepEqual(await savedValue("mods.autoDark.excluded"), []);
    assert.deepEqual(await savedValue("mods.autoDark.forced"), ["127.0.0.1"]);
    await chooseRule("reset dark", /^Use automatic dark mode/);
    assert.deepEqual(await savedValue("mods.autoDark.forced"), []);
    await chooseRule(
      "exclude playback",
      /^Exclude this site from Playback Speed/,
    );
    await chooseRule(
      "include playback",
      /^Include this site in Playback Speed/,
    );
    assert.deepEqual(await savedValue("mods.playbackSpeed.rules.v1"), [
      { pattern: "127.0.0.1", mode: "allow", subdomains: false },
    ]);
    await chooseRule("exclude highlight", /^Exclude this site from selection/);
    assert.deepEqual(
      (await savedValue("mods.selectionHighlight.v1")).excluded,
      ["127.0.0.1"],
    );
    await chooseRule("exclude middle", /^Exclude this site from middle-click/);
    assert.equal(
      (await savedValue("mods.middleClickSearch.v1")).rules[0].mode,
      "native",
    );
    await chooseRule(
      "exclude discard",
      /^Exclude this site from automatic tab discard/,
    );
    assert.equal(
      (await savedValue("mods.tabs.autoDiscard.v1")).rules[0].trigger,
      "protect",
    );
    await chooseRule("remove quick discard", /^Remove quick discard/);
    assert.equal(
      (await savedValue("mods.tabs.autoDiscard.v1")).rules.length,
      1,
    );
    for (const [query, label] of [
      ["pin this site", /^Pin tabs from this site/],
      ["block images", /^Block image requests on this site/],
      ["redirect", /^Redirect a URL on this site/],
    ]) {
      const draftPage = context.waitForEvent("page", { timeout: 6000 });
      await chooseRule(query, label);
      const draft = await draftPage;
      await draft.waitForFunction(
        () =>
          Array.from(document.querySelectorAll("input")).some(
            (field) => field.value === "127.0.0.1",
          ),
        undefined,
        { timeout: 5000 },
      );
      await draft.close();
      await page.bringToFront();
    }
    const forged = await controls.evaluate(async () => {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      return chrome.runtime.sendMessage({
        target: "background",
        type: "site-action",
        request: { action: "dark-never", id: tab.id, url: tab.url },
      });
    });
    assert.equal(forged.ok, false);
    for (const count of [1, 0]) {
      const panelAction = await searchPalette("Toggle Browser Mods side panel");
      await panelAction
        .getByRole("option", { name: /Toggle Browser Mods side panel/ })
        .click({ timeout: 4000 });
      await page.waitForTimeout(700);
      assert.equal(
        await worker.evaluate(
          // Chrome also reports the mounted child views as panel contexts.
          // Count the top-level sidebar document, including a selected view.
          async () =>
            (
              await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })
            ).filter(
              (c) =>
                c.documentUrl?.split("?")[0] ===
                chrome.runtime.getURL("assistant.html"),
            ).length,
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
