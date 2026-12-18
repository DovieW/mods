const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mods-workspace-"));
  const extension = path.resolve(
    process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
  );
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    ignoreDefaultArgs: ["--hide-scrollbars"],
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
    const commandCount = await worker.evaluate(
      () =>
        Object.keys(chrome.runtime.getManifest().commands).filter(
          (name) => !name.startsWith("_"),
        ).length,
    );
    const base = `chrome-extension://${id}/`;
    const errors = [];
    const page = async (url) => {
      const opened = await context.newPage();
      opened.on("pageerror", (e) => errors.push(e.message));
      await opened.goto(url);
      return opened;
    };
    await worker.evaluate(() =>
      chrome.storage.sync.set({
        "mods.ui.v1.pins": ["copy-screenshot-plain"],
      }),
    );
    let popup = await page(base + "popup.html");
    const detailsButton = popup.getByRole("button", {
      name: "Chrome extension details",
    });
    const gear = popup.getByRole("button", { name: "Options", exact: true });
    await gear.waitFor();
    assert.ok(
      (await detailsButton.boundingBox()).x < (await gear.boundingBox()).x,
    );
    const detailsOpened = context.waitForEvent("page");
    await detailsButton.click();
    const details = await detailsOpened;
    await details.waitForURL(`chrome://extensions/?id=${id}`);
    await details.close();
    popup = await page(base + "popup.html");
    const customize = popup.getByRole("button", { name: "Customize popup" });
    await customize.waitFor();
    assert.equal(await popup.locator(".result, kbd, nav, input").count(), 0);
    await popup.setViewportSize({ width: 800, height: 153 });
    assert.equal(
      (await popup.locator(".popup-workspace").boundingBox()).height,
      600,
    );
    await popup.setViewportSize({ width: 1000, height: 700 });
    const { width, height } = await popup
      .locator(".popup-workspace")
      .boundingBox();
    assert.deepEqual({ width, height }, { width: 520, height: 600 });

    const source = await page("data:text/html,Options placement source");
    const later = await page("data:text/html,Options placement following tab");
    await source.bringToFront();
    const settingsOpened = context.waitForEvent("page");
    await customize.click();
    const picker = await settingsOpened;
    await picker.getByRole("heading", { name: "Toolbar popup" }).waitFor();
    const placement = await picker.evaluate(async () => {
      const options = await chrome.tabs.getCurrent();
      const sourceId = Number(
        new URL(location.href).searchParams.get("sourceTab"),
      );
      const source = await chrome.tabs.get(sourceId);
      return { offset: options.index - source.index, sourceUrl: source.url };
    });
    assert.deepEqual(placement, { offset: 1, sourceUrl: source.url() });
    const widthSetting = picker.getByRole("combobox", { name: "Popup width" });
    const widthProbe = await page(base + "popup.html");
    await widthProbe.setViewportSize({ width: 1000, height: 700 });
    await widthProbe.getByRole("button", { name: "Customize popup" }).waitFor();
    for (const preset of [400, 640, 800, 520]) {
      await picker.bringToFront();
      await widthSetting.click();
      await picker
        .getByRole("option", { name: new RegExp(`${preset} px$`) })
        .click();
      await widthProbe.waitForFunction(
        (value) =>
          document.querySelector(".popup-workspace")?.getBoundingClientRect()
            .width === value,
        preset,
      );
      await picker
        .getByRole("region", { name: "Popup preview" })
        .getByText(`Sample preview · ${preset} px`, { exact: true })
        .waitFor();
    }
    await widthProbe.setViewportSize({ width: 380, height: 700 });
    assert.equal(
      (await widthProbe.locator(".popup-workspace").boundingBox()).width,
      380,
    );
    await widthProbe.close();

    await later.close();
    await source.close();
    await picker.close();
    popup = await page(base + "popup.html");
    await popup
      .getByRole("button", { name: "Command palette", exact: true })
      .click();
    const fullPageSearch = popup.getByRole("combobox", {
      name: "Search Browser Mods",
    });
    await fullPageSearch.press("Control+n");
    assert.equal(
      await fullPageSearch.getAttribute("aria-activedescendant"),
      "result-1",
    );
    await fullPageSearch.press("Control+p");
    assert.equal(
      await fullPageSearch.getAttribute("aria-activedescendant"),
      "result-0",
    );
    await fullPageSearch.fill("find tab");
    assert.equal(
      await popup.getByRole("option").first().innerText(),
      "Find tab",
    );
    await popup.getByRole("option", { name: "Find tab", exact: true }).click();
    const tabSearch = popup.getByRole("combobox", { name: "Search tabs" });
    await tabSearch.fill("example");
    await tabSearch.press("Escape");
    assert.equal(await tabSearch.inputValue(), "");
    await tabSearch.press("Escape");
    await fullPageSearch.waitFor();

    await fullPageSearch.fill("full");
    await popup
      .getByRole("option", { name: /Fast full-page capture/ })
      .waitFor();
    await popup
      .getByRole("option", { name: /Scroll and stitch full page/ })
      .waitFor();
    await fullPageSearch.fill("page scripts");
    await popup
      .getByRole("option", { name: "Page scripts", exact: true })
      .waitFor();
    await fullPageSearch.fill("page rules");
    await popup.getByRole("option", { name: /^Page rules/ }).waitFor();
    await popup.close();

    const options = await page(base + "options.html");
    const nav = options.getByRole("navigation", { name: "Options sections" });
    const heading = (name) =>
      options.getByRole("heading", { name, exact: true });
    const main = options.locator("main");
    const browsePage = async (name) => {
      await nav.getByRole("link", { name, exact: true }).click();
      await heading(name).waitFor();
    };
    const open = async (group, leaf) => {
      await browsePage(group);
      await main.getByRole("link", { name: leaf, exact: true }).click();
      await heading(leaf).waitFor();
    };
    await heading("Toolbar popup").waitFor();
    const destinations = [];
    for (const name of ["All mods", "Customize", "Maintenance"]) {
      await browsePage(name);
      const links = main.locator(".library-row a");
      await links.first().waitFor();
      assert.equal(
        await links.count(),
        name === "All mods" ? 33 : name === "Maintenance" ? 7 : 6,
      );
      destinations.push(
        ...(await links.evaluateAll((links) =>
          links.map((link) => ({
            label: link.textContent.trim(),
            icon: link.querySelector("img.mod-icon")?.getAttribute("src"),
          })),
        )),
      );
    }
    const playback = destinations.find(
      ({ label }) => label === "Playback Speed",
    );
    const mediaDestination = destinations.find(
      ({ label }) => label === "Media controls",
    );
    assert.ok(playback?.icon);
    assert.notEqual(playback.icon, mediaDestination?.icon);
    const destinationIcons = destinations.map(({ icon }) => icon);
    assert.equal(destinationIcons.length, 46);
    assert.equal(new Set(destinationIcons).size, destinationIcons.length);
    assert.ok(
      destinationIcons.every((url) => /^\/mod-icons\/[a-z-]+\.svg$/.test(url)),
    );
    assert.ok(
      await options.evaluate(async (sources) => {
        const dimensions = await Promise.all(
          sources.map(async (source) => {
            const icon = new Image();
            icon.src = source;
            await icon.decode();
            return icon.naturalWidth === 24 && icon.naturalHeight === 24;
          }),
        );
        return dimensions.every(Boolean);
      }, destinationIcons),
    );
    const settingsHeader = options.getByRole("banner");
    const brand = settingsHeader.getByRole("heading", {
      name: "Dovie’s Browser Mods",
    });
    const searchSettings = settingsHeader.getByRole("searchbox", {
      name: "Search settings",
    });
    assert.equal(
      await brand.locator("img").evaluate(async (icon) => {
        await icon.decode();
        return icon.naturalWidth;
      }),
      48,
    );
    assert.ok(
      (await brand.boundingBox()).x < (await searchSettings.boundingBox()).x,
    );
    await nav.getByRole("link", { name: "Rules", exact: true }).click();
    await heading("Rules").waitFor();
    await main.getByRole("searchbox", { name: "Filter rules" }).waitFor();
    await nav.getByRole("link", { name: "Customize", exact: true }).click();
    await heading("Customize").locator("svg").waitFor();
    await browsePage("Reading & search");
    assert.equal(await main.locator(".library-cards a").count(), 5);
    await main.getByRole("link", { name: "Dark mode", exact: true }).click();
    await heading("Dark mode").waitFor();
    await main.getByRole("button", { name: "Back", exact: true }).click();
    await heading("Reading & search").waitFor();
    await browsePage("Recently configured");
    assert.equal(
      await main.getByRole("link", { name: "Dark mode", exact: true }).count(),
      0,
    );
    await open("All mods", "Media controls");
    const media = options.getByRole("checkbox", { name: "Enable media tools" });
    assert.match(
      await media.getAttribute("aria-describedby"),
      /media-tools-help/,
    );
    await options
      .getByRole("button", { name: "Mute all tabs", exact: true })
      .waitFor();
    const reopenPopup = await page(base + "popup.html");
    const reopenedSettings = context.waitForEvent("page");
    await reopenPopup
      .getByRole("button", { name: "Options", exact: true })
      .click();
    const remembered = await reopenedSettings;
    await remembered
      .getByRole("heading", { name: "Media controls", exact: true })
      .waitFor();
    await remembered.close();
    await open("All mods", "Tab switching");
    const pause = options.getByLabel("Pause before a fresh switch (seconds)");
    await pause.fill("2.75");
    await pause.press("Tab");
    const readSync = (key) =>
      worker.evaluate(
        async (key) => (await chrome.storage.sync.get(key))[key],
        key,
      );
    async function until(read, expected) {
      for (let attempt = 0; attempt < 80; attempt++) {
        if (JSON.stringify(await read()) === JSON.stringify(expected)) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.deepEqual(await read(), expected);
    }
    await until(() => readSync("tabSwitchingV1-pauseMs"), 2750);
    await options.getByRole("button", { name: "Restore defaults" }).click();
    await until(() => readSync("tabSwitchingV1-pauseMs"), 1500);
    await browsePage("Recently configured");
    await main
      .getByRole("link", { name: "Tab switching", exact: true })
      .waitFor();
    await worker.evaluate(async () => {
      const at = Date.now();
      await chrome.storage.local.set({
        "mods.actionLog.v1": [
          {
            at,
            action: "copy-screenshot",
            level: "error",
            code: "action_failed",
          },
          {
            at,
            action: "switch-to-last-tab",
            level: "info",
            source: "assistant",
          },
          { at: at - 1, action: "playback-faster", level: "info" },
          { at: at - 2, action: "bookmark", level: "info" },
          { at: at - 3, action: "playback-slower", level: "info" },
        ],
      });
    });
    await browsePage("Recently used");
    await main
      .getByRole("link", { name: "Playback Speed", exact: true })
      .waitFor();
    assert.deepEqual(
      await main
        .locator(".library-row a")
        .evaluateAll((links) => links.map((l) => l.getAttribute("aria-label"))),
      ["Playback Speed", "Quick Bookmark"],
    );
    await nav.getByRole("link", { name: "All mods" }).press("Enter");
    await main.getByRole("button", { name: "A–Z" }).press("Space");
    await main.locator(".alphabetical").waitFor();
    const labels = await main.locator(".library-row a").allTextContents();
    assert.deepEqual(
      labels,
      [...labels].sort((a, b) => a.localeCompare(b)),
    );
    await options.keyboard.press("Control+k");
    await options.waitForFunction(
      () => document.activeElement?.type === "search",
    );
    await searchSettings.fill("rules");
    const currentResult = main.locator("#settings-results [aria-current=true]");
    await currentResult.filter({ hasText: "Manage site rules" }).waitFor();
    await searchSettings.press("ArrowUp");
    assert.equal(
      await currentResult.getAttribute("id"),
      `setting-result-${(await main.locator("#settings-results button").count()) - 1}`,
    );
    await searchSettings.press("ArrowDown");
    await searchSettings.press("ArrowDown");
    await searchSettings.press("ArrowDown");
    await currentResult.filter({ hasText: "URL rules" }).waitFor();
    assert.equal(
      await searchSettings.getAttribute("aria-activedescendant"),
      await currentResult.getAttribute("id"),
    );
    assert.ok(
      await searchSettings.evaluate((el) => el === document.activeElement),
    );
    await searchSettings.press("Enter");
    await heading("URL rules").waitFor();
    await main.getByRole("button", { name: "Back", exact: true }).click();
    await currentResult.filter({ hasText: "Manage site rules" }).waitFor();
    await searchSettings.press("ArrowDown");
    await searchSettings.fill("dark reader");
    await searchSettings.press("Enter");
    await heading("Dark mode").waitFor();
    await main.getByRole("button", { name: "Back", exact: true }).click();
    await options.getByRole("region", { name: "Settings results" }).waitFor();
    assert.equal(await searchSettings.inputValue(), "dark reader");
    await searchSettings.press("Escape");
    await main.locator(".alphabetical").waitFor();
    await options.goto(base + "options.html#Mods%7CscreenshotLabelCorner");
    await heading("Screenshots").waitFor();
    await options.waitForFunction(
      () => document.activeElement?.id === "screenshotLabelCorner",
    );
    assert.equal(
      await nav
        .getByRole("link", { name: "Capture & share" })
        .getAttribute("aria-current"),
      "page",
    );

    await open("Customize", "Assignment history");
    const assignmentFrame = options.frameLocator(
      'iframe[title="Shortcut setup and history"]',
    );
    await assignmentFrame.locator("#shortcuts tr").first().waitFor();
    assert.equal(
      await assignmentFrame.locator("#shortcuts tr").count(),
      commandCount,
    );
    await options.goto(base + "options.html#Shortcuts%7Cshortcut-history");
    await heading("Assignment history").waitFor();
    await open("Maintenance", "Permissions");
    await heading("Required permissions").waitFor();
    const manifest = await options.evaluate(() => chrome.runtime.getManifest());
    assert.equal(
      await main.locator("li.site-access-row").count(),
      manifest.permissions.length + manifest.optional_permissions.length + 1,
    );
    const approve = main.getByRole("button", {
      name: "Approve all",
      exact: true,
    });
    const missing = await options.evaluate(async () => {
      const current = await chrome.permissions.getAll();
      const request = chrome.permissions.request;
      chrome.permissions.request = async (payload) => {
        chrome.permissions.request = request;
        window.requestedPermissions = payload;
        return false;
      };
      return chrome.runtime
        .getManifest()
        .optional_permissions.filter(
          (key) => !current.permissions.includes(key),
        );
    });
    await approve.click();
    await main.getByText(/Chrome did not approve/).waitFor();
    assert.deepEqual(
      await options.evaluate(() => window.requestedPermissions),
      { permissions: missing, origins: ["<all_urls>"] },
    );
    // Headless Chrome cannot confirm its native prompt. Simulate the user's
    // decision only in this options document, then reload to restore the API.
    await options.evaluate(async () => {
      const grants = await chrome.permissions.getAll();
      chrome.permissions.getAll = async () => grants;
      chrome.permissions.contains = async ({ origins }) =>
        origins.every((origin) => grants.origins.includes(origin));
      chrome.permissions.request = async ({
        permissions = [],
        origins = [],
      }) => {
        grants.permissions.push(...permissions);
        grants.origins.push(...origins);
        return true;
      };
      chrome.permissions.remove = async ({
        permissions = [],
        origins = [],
      }) => {
        grants.permissions = grants.permissions.filter(
          (key) => !permissions.includes(key),
        );
        grants.origins = grants.origins.filter((key) => !origins.includes(key));
        return true;
      };
    });
    await approve.click();
    await main
      .getByRole("button", { name: "All approved", exact: true })
      .waitFor({ timeout: 4000 });
    await main
      .getByRole("button", { name: "Revoke All sites", exact: true })
      .click();
    await main
      .getByRole("button", { name: "Approve All sites", exact: true })
      .waitFor();
    await main
      .getByRole("button", { name: "Revoke Browsing history", exact: true })
      .click();
    await main
      .getByRole("button", { name: "Approve Browsing history", exact: true })
      .waitFor();
    await main
      .getByRole("button", { name: "Approve Browsing history", exact: true })
      .click();
    await main
      .getByRole("button", { name: "Revoke Browsing history", exact: true })
      .waitFor();
    await options.reload();
    await heading("Permissions").waitFor();
    await open("Maintenance", "Backups");
    await heading("Interface settings").waitFor();
    await heading("Keyboard shortcuts").waitFor();
    const interfaceExport = options.waitForEvent("download");
    await options
      .getByRole("button", { name: "Export interface settings" })
      .click();
    const settingsPath = await (await interfaceExport).path();
    const settingsFile = options.getByLabel("Import interface settings");
    await settingsFile.setInputFiles({
      name: "invalid-settings.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ version: 2, preferences: {} })),
    });
    await options
      .getByRole("alert")
      .getByText("Invalid settings backup.")
      .waitFor();
    await options.getByRole("button", { name: "Dismiss error" }).click();
    await settingsFile.setInputFiles(settingsPath);
    await options.getByRole("status").getByText("Imported settings.").waitFor();
    await options
      .getByRole("button", { name: "Undo last settings import" })
      .click();
    await options
      .getByRole("status")
      .getByText("Restored settings from before the last import.")
      .waitFor();
    await options.goto(base + "options.html#Shortcut%20backup");
    await heading("Backups").waitFor();
    await options.waitForFunction(
      () => document.activeElement?.id === "shortcut-backup",
    );
    const backup = options.frameLocator(
      'iframe[title="Shortcut backup and recovery"]',
    );
    await backup
      .getByRole("button", { name: "Remember current shortcuts" })
      .click();
    const exportButton = backup.getByRole("button", {
      name: "Export shortcut backup",
    });
    const download = options.waitForEvent("download");
    await exportButton.click();
    assert.match(
      (await download).suggestedFilename(),
      /^simple-shortcuts-.+\.json$/,
    );
    await options.goto(base + "options.html#Interface%20backup");
    await heading("Backups").waitFor();
    await options.waitForFunction(
      () => document.activeElement?.id === "backup-settings",
    );
    await options.getByLabel("Import interface settings").setInputFiles({
      name: "bad.json",
      mimeType: "application/json",
      buffer: Buffer.from('{"version":1,"preferences":{"layout":"bad"}}'),
    });
    await options
      .getByRole("alert")
      .filter({ hasText: "Invalid settings backup" })
      .waitFor();
    await options.getByRole("button", { name: "Dismiss error" }).click();
    await open("Customize", "Toolbar popup");
    const field = options.getByRole("button", { name: "Add an item" });
    const list = options.getByRole("listbox");
    const itemSearch = options.getByRole("combobox", {
      name: "Search popup items",
    });
    await field.press("Enter");
    await list.waitFor();
    await list.getByRole("group", { name: "Tabs & windows" }).waitFor();
    await list.getByRole("group", { name: "Mini views" }).waitFor();
    await itemSearch.fill("zz-no-such-item");
    await list.getByText("No matching items.").waitFor();
    await options.keyboard.press("Escape");
    await list.waitFor({ state: "hidden" });
    await options.waitForFunction(
      (element) => document.activeElement === element,
      await field.elementHandle(),
    );
    const add = async (label) => {
      await field.click();
      await itemSearch.fill(label);
      await list.getByRole("option", { name: label, exact: true }).click();
      if (label === "RDP download helper")
        await options
          .getByRole("button", { name: "Add mini view", exact: true })
          .click();
      await list.waitFor({ state: "hidden" });
    };
    const curatedKey = "mods.ui.v1.popupItems";
    await field.press("Enter");
    await itemSearch.fill("screenshot");
    await list
      .getByRole("option", { name: "Newer recent tab" })
      .waitFor({ state: "hidden" });
    await itemSearch.fill("screenshot with url");
    await list
      .getByRole("option", { name: "Copy screenshot with URL" })
      .waitFor();
    await itemSearch.press("ArrowDown");
    await itemSearch.press("ArrowUp");
    await itemSearch.press("Enter");
    await until(() => readSync(curatedKey), ["copy-screenshot"]);
    await add("Pin / unpin tabs");
    await until(() => readSync(curatedKey), ["copy-screenshot", "pin-tab"]);
    await add("RDP download helper");
    await until(
      () => readSync(curatedKey),
      ["copy-screenshot", "pin-tab", "rdp-tools"],
    );
    await options
      .getByRole("button", { name: "Move Pin / unpin tabs up" })
      .click();
    const order = ["pin-tab", "copy-screenshot", "rdp-tools"];
    await until(() => readSync(curatedKey), order);
    const reorderReview = process.env.MODS_REORDER_ARTIFACTS;
    if (reorderReview) await fs.mkdir(reorderReview, { recursive: true });
    async function dragRow(scope, id, target, fraction, escape = false) {
      const grip = scope.locator(
        `[data-reorder-item="${id}"] [data-reorder-grip]`,
      );
      const destination = scope.locator(`[data-reorder-item="${target}"]`);
      await destination.scrollIntoViewIfNeeded();
      await grip.scrollIntoViewIfNeeded();
      const grab = await grip.boundingBox();
      const drop = await destination.boundingBox();
      assert(grab && drop);
      await options.mouse.move(
        grab.x + grab.width / 2,
        grab.y + grab.height / 2,
      );
      await options.mouse.down();
      await options.mouse.move(
        grab.x + grab.width / 2,
        drop.y + drop.height * fraction,
        { steps: 12 },
      );
      await scope.locator("[data-reorder-active]").waitFor();
      await scope.and(options.locator("[data-reorder-target]")).waitFor();
      if (escape && reorderReview)
        await options.screenshot({
          path: path.join(reorderReview, "toolbar-drag.png"),
        });
      if (escape) await options.keyboard.press("Escape");
      await options.mouse.up();
      await scope
        .locator("[data-reorder-active]")
        .waitFor({ state: "detached" });
    }
    const popupOrder = options.getByRole("list", { name: "Popup item order" });
    await dragRow(popupOrder, "rdp-tools", "pin-tab", 0.15, true);
    assert.deepEqual(await readSync(curatedKey), order);
    await dragRow(popupOrder, "rdp-tools", "pin-tab", 0.15);
    await until(
      () => readSync(curatedKey),
      ["rdp-tools", "pin-tab", "copy-screenshot"],
    );
    await dragRow(popupOrder, "rdp-tools", "copy-screenshot", 0.85);
    await until(() => readSync(curatedKey), order);
    await options.emulateMedia({ reducedMotion: "reduce" });
    await open("Customize", "Command palette");
    const actionSearch = options.getByRole("searchbox", {
      name: "Find a palette action",
    });
    await actionSearch.fill("playback");
    const paletteOrder = options.getByRole("list", {
      name: "Palette action order",
    });
    const actionIds = () =>
      paletteOrder
        .locator(":scope > li")
        .evaluateAll((rows) => rows.map((row) => row.dataset.reorderItem));
    const previous = await actionIds();
    assert(previous.length >= 4);
    await dragRow(paletteOrder, previous[0], previous[2], 0.85);
    const first = previous[0];
    const moved = [previous[1], previous[2], first, ...previous.slice(3)];
    await until(actionIds, moved);
    const saved = await readSync("mods.ui.v1.order");
    assert.deepEqual(
      saved.filter((id) => moved.includes(id)),
      moved,
    );
    const grip = paletteOrder.locator(
      `[data-reorder-item="${first}"] [data-reorder-grip]`,
    );
    await grip.press("Alt+ArrowUp");
    const keyboardOrder = [
      previous[1],
      first,
      previous[2],
      ...previous.slice(3),
    ];
    await until(actionIds, keyboardOrder);
    assert(await grip.evaluate((button) => button === document.activeElement));
    if (reorderReview) {
      await options.screenshot({
        path: path.join(reorderReview, "palette-actions.png"),
      });
      await options.setViewportSize({ width: 460, height: 760 });
      assert(
        await options.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await options.screenshot({
        path: path.join(reorderReview, "palette-narrow.png"),
      });
      await options.setViewportSize({ width: 1280, height: 720 });
    }
    await open("Customize", "Toolbar popup");
    await options.emulateMedia({ reducedMotion: "no-preference" });
    popup = await page(base + "popup.html");
    await popup.locator(".result").nth(1).waitFor();
    const commands = () => popup.locator(".result").allTextContents();
    assert.deepEqual(await commands(), [
      "Pin / unpin tabs",
      "Copy screenshot with URL",
    ]);
    await popup.waitForFunction(() => {
      const icons = [...document.querySelectorAll(".result > .mod-label img")];
      return (
        icons.length === 2 && icons.every((icon) => icon.naturalWidth === 24)
      );
    });
    assert.equal(await popup.locator("kbd, nav, input").count(), 0);
    assert.equal(
      await popup
        .getByRole("button", { name: "RDP download helper settings" })
        .count(),
      0,
    );
    // Shortcut assignments never decide which picks are visible.
    assert.ok(
      await popup.evaluate(async () =>
        (await chrome.commands.getAll()).some(
          ({ name, shortcut }) => name.endsWith("-copy-screenshot") && shortcut,
        ),
      ),
    );
    await open("Customize", "Command palette");
    const findAction = options.getByRole("searchbox", {
      name: "Find a palette action",
    });
    await findAction.fill("pin / unpin");
    await options
      .getByRole("button", { name: "Hide Pin / unpin tabs" })
      .waitFor();
    assert.equal(
      await options
        .getByRole("button", { name: "Hide Copy screenshot with URL" })
        .count(),
      0,
    );
    await findAction.clear();
    await options.getByLabel("Search settings").fill("open command");
    await options
      .getByRole("button", { name: /^Open command palette/ })
      .click();
    await options
      .getByRole("button", { name: "Set keyboard shortcut" })
      .waitFor();
    const paletteSearch = options.getByRole("combobox", {
      name: "Sort results",
      exact: true,
    });
    const horizontalLayout = () =>
      options
        .locator(".workspace > header, .settings-layout nav, main")
        .evaluateAll((elements) =>
          elements.map((element) => {
            const { x, width } = element.getBoundingClientRect();
            return { x, width };
          }),
        );
    const originalViewport = options.viewportSize();
    for (const width of [1440, 520]) {
      await options.setViewportSize({ width, height: 700 });
      await paletteSearch.scrollIntoViewIfNeeded();
      const closed = await horizontalLayout();
      await paletteSearch.press("Enter");
      await list.waitFor();
      await options.locator("body[data-scroll-locked]").waitFor();
      assert.deepEqual(await horizontalLayout(), closed);
      await options.keyboard.press("Escape");
      await list.waitFor({ state: "hidden" });
      await options
        .locator("body[data-scroll-locked]")
        .waitFor({ state: "detached" });
      assert.deepEqual(await horizontalLayout(), closed);
    }
    await options.setViewportSize(originalViewport);
    await options
      .getByRole("button", {
        name: "Hide Copy screenshot with URL",
        exact: true,
      })
      .click();
    await until(() => readSync("mods.ui.v1.hidden"), ["copy-screenshot"]);
    assert.deepEqual(await commands(), [
      "Pin / unpin tabs",
      "Copy screenshot with URL",
    ]);

    await worker.evaluate(() =>
      chrome.storage.session.set({ "mods.palette.open": true }),
    );
    await worker.evaluate(() =>
      chrome.storage.local.set({
        "mods.actionLog.v1": [
          {
            action: "copy-url",
            level: "error",
            code: "invalid_target",
            at: Date.now(),
          },
          { action: "pin-tab", level: "info", at: Date.now() - 10 },
        ],
      }),
    );
    const palette = await page(base + "popup.html");
    const input = palette.getByRole("combobox", {
      name: "Search Browser Mods",
    });
    await palette.setViewportSize({ width: 620, height: 61 });
    await palette.getByRole("option").first().waitFor();
    assert.match(
      await palette.getByRole("option").first().innerText(),
      /Pin \/ unpin tabs/,
    );
    const paletteViewport = await palette
      .locator(".palette-layout")
      .boundingBox();
    assert.equal(paletteViewport.height, 430);
    await palette.setViewportSize({ width: 800, height: 600 });
    await input.fill("screenshot");
    const screenshotCommand = palette.getByRole("option", {
      name: /Copy screenshot with URL/,
    });
    assert.equal(await screenshotCommand.count(), 0);
    await options
      .getByRole("button", {
        name: "Hide Copy screenshot with URL",
        exact: true,
      })
      .click();
    await screenshotCommand.waitFor();
    await input.press("ArrowDown");
    assert.equal(await palette.locator("[aria-selected=true]").count(), 1);
    await input.fill("Find tab");
    await palette
      .getByRole("option", { name: "Find tab", exact: true })
      .click();
    await palette
      .getByRole("combobox", { name: "Search tabs" })
      .press("Escape");
    await input.waitFor();
    const sources = options.locator("#searchMode");
    for (const label of [
      "Open tabs",
      "Bookmarks",
      "Open groups",
      "Saved groups",
      "Settings",
      "Actions",
    ]) {
      const toggle = sources.getByRole("checkbox", {
        name: label,
        exact: true,
      });
      const before = await toggle.getAttribute("aria-checked");
      await toggle.click();
      await toggle
        .and(options.locator('[aria-checked="' + (before !== "true") + '"]'))
        .waitFor();
      await toggle.click();
      await toggle
        .and(options.locator('[aria-checked="' + before + '"]'))
        .waitFor();
    }
    for (const label of [
      "Manual order",
      "Name A–Z",
      "Name Z–A",
      "Last used first",
    ]) {
      await paletteSearch.click();
      await list.getByRole("option", { name: label, exact: true }).click();
      await input.fill("copy-url");
      await palette.getByRole("option", { name: /Copy links/ }).waitFor();
    }
    await open("All mods", "Screenshots");
    const clipboardEnabled = options.getByRole("checkbox", {
      name: "Enable Clipboard & capture",
    });
    await clipboardEnabled.click();
    await clipboardEnabled
      .and(options.locator('[aria-checked="false"]'))
      .waitFor();
    await popup
      .getByRole("button", { name: "Copy screenshot with URL" })
      .waitFor({ state: "hidden" });
    await input.fill("screenshot");
    await screenshotCommand.waitFor({ state: "hidden" });
    await open("Customize", "Command palette");
    await options
      .getByRole("checkbox", { name: "Include disabled features in search" })
      .click();
    await palette
      .getByRole("option", {
        name: /Enable Clipboard.*Copy screenshot with URL/,
      })
      .waitFor();
    await open("All mods", "Screenshots");
    await clipboardEnabled.click();
    await clipboardEnabled
      .and(options.locator('[aria-checked="true"]'))
      .waitFor();

    await options.getByLabel("Search settings").fill("location");
    await options
      .getByRole("button", { name: /Command palette location/ })
      .click();
    await options.waitForFunction(
      () => document.activeElement?.id === "placement",
    );
    await options.keyboard.press("Enter");
    const focusedOption = options.locator(
      '[data-slot="select-item"]:focus-visible',
    );
    await focusedOption.waitFor();
    assert.equal(
      await focusedOption.evaluate(
        (item) => getComputedStyle(item).outlineStyle,
      ),
      "none",
    );
    await options.keyboard.press("End");
    await focusedOption.filter({ hasText: "Centered page launcher" }).waitFor();
    await options.keyboard.press("Home");
    await focusedOption.filter({ hasText: "Toolbar popup" }).waitFor();
    await options.keyboard.press("Escape");
    await options.getByLabel("Search settings").fill("screenshot url");
    await options.getByRole("button", { name: /Screenshot URL label/ }).click();
    await options.waitForFunction(
      () => document.activeElement?.id === "screenshotLabelCorner",
    );
    await options.goBack();
    await heading("Command palette").waitFor();
    await options.goForward();
    await heading("Screenshots").waitFor();
    await options.getByLabel("Search settings").fill("full page");
    await options
      .getByRole("button", { name: /Full-page capture shortcut/ })
      .click();
    await options.waitForFunction(
      () => document.activeElement?.id === "full-page-capture-method",
    );
    const captureControls = options.getByRole("group", {
      name: "Full-page capture",
    });
    const method = captureControls.getByRole("combobox", {
      name: "Capture method",
    });
    const output = captureControls.getByRole("combobox", {
      name: "After capture",
    });
    await options.setViewportSize({ width: 1440, height: 900 });
    const methodWide = await method.boundingBox();
    const outputWide = await output.boundingBox();
    assert.ok(
      methodWide &&
        outputWide &&
        outputWide.x > methodWide.x + methodWide.width + 4,
    );
    await captureControls.getByText("Download access", { exact: true }).click();
    await captureControls
      .getByRole("button", { name: "Allow PDF and PNG downloads" })
      .waitFor();
    await captureControls.getByText("Download access", { exact: true }).click();
    assert.equal(
      await captureControls
        .getByRole("button", { name: "Allow PDF and PNG downloads" })
        .isVisible(),
      false,
    );
    await options.setViewportSize({ width: 390, height: 640 });
    const methodNarrow = await method.boundingBox();
    const outputNarrow = await output.boundingBox();
    assert.ok(
      methodNarrow &&
        outputNarrow &&
        outputNarrow.y > methodNarrow.y + methodNarrow.height,
    );
    assert.ok(
      await options.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const browse = options.getByRole("button", { name: "Browse settings" });
    assert.equal(await nav.isVisible(), false);
    await browse.click();
    await browsePage("Reading & search");
    await main.getByRole("link", { name: "Quick Bookmark" }).click();
    const bookmarkHeading = heading("Quick Bookmark");
    await bookmarkHeading.waitFor();
    assert.equal(await nav.isVisible(), false);
    await options.waitForFunction(
      () => document.activeElement?.textContent === "Quick Bookmark",
    );
    await browse.click();
    const featureNav = nav.getByRole("link", { name: "Reading & search" });
    assert.equal(await featureNav.getAttribute("aria-current"), "page");
    await featureNav.press("Escape");
    assert.equal(await nav.isVisible(), false);
    await browse.click();
    await searchSettings.fill("github dark");
    assert.equal(await nav.isVisible(), false);
    await options
      .getByRole("button", { name: /GitHub Dark Default Chrome theme/ })
      .click();
    await heading("Chrome theme").waitFor();
    await options.getByRole("heading", { name: "Dovie’s Theme" }).waitFor();
    assert.ok(
      await options.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const [themeDownload] = await Promise.all([
      options.waitForEvent("download"),
      options.getByRole("link", { name: "Download theme ZIP" }).click(),
    ]);
    assert.equal(themeDownload.suggestedFilename(), "dovies-theme.zip");
    const archive = await themeDownload.path();
    const themeDirectory = path.join("themes", "dovies-theme");
    const files = await fs.readdir(themeDirectory);
    const archivedFiles = execFileSync("unzip", ["-Z1", archive], {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    assert.deepEqual(archivedFiles.sort(), files.sort());
    for (const file of files) {
      assert.deepEqual(
        execFileSync("unzip", ["-p", archive, file]),
        await fs.readFile(path.join(themeDirectory, file)),
      );
    }
    const chromeExtensionsOpened = context.waitForEvent("page");
    await options
      .getByRole("button", { name: "Open Chrome Extensions" })
      .click();
    const chromeExtensions = await chromeExtensionsOpened;
    await chromeExtensions.waitForURL("chrome://extensions/");
    await chromeExtensions.close();
    await popup.setViewportSize({ width: 390, height: 430 });
    assert.ok(
      await popup.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );

    const portalUrl = "https://office.example.test/vdesk/webtop.eui";
    await context.route(portalUrl, (route) =>
      route.fulfill({ body: "Portal fixture" }),
    );
    const portal = await page(portalUrl);
    const rdpPopup = await context.newPage();
    await portal.bringToFront();
    await rdpPopup.goto(base + "popup.html");
    const rdpOpened = context.waitForEvent("page");
    await rdpPopup
      .getByRole("button", { name: "RDP download helper settings" })
      .click();
    const rdpSettings = await rdpOpened;
    await rdpSettings
      .getByRole("heading", { name: "RDP download helper" })
      .waitFor();
    await rdpSettings.getByLabel("F5 desktop tile name").waitFor();
    await rdpSettings.close();
    await searchSettings.fill("highlight selected text");
    await options
      .getByRole("button", { name: /Highlight selected text/ })
      .click();
    await options.waitForFunction(
      () => document.activeElement?.id === "selection-highlight-settings",
    );
    const searchPopup = await page(base + "popup.html");
    await searchPopup
      .getByRole("button", { name: "Command palette", exact: true })
      .click();
    await searchPopup
      .getByRole("combobox", { name: "Search Browser Mods" })
      .fill("test a url");
    const rulesOpened = context.waitForEvent("page", { timeout: 5000 });
    await searchPopup
      .getByRole("option", { name: /Test a URL across link/ })
      .click({ modifiers: ["Control", "Shift"] });
    const rules = await rulesOpened;
    await rules.waitForFunction(
      () => document.activeElement?.id === "test-url",
    );
    await rules.close();
    await searchPopup.close();
    const launcher = await page(base + "launcher.html");
    await launcher.waitForTimeout(200);
    assert.equal(await launcher.locator("#app").innerText(), "");
    assert.deepEqual(errors, []);
    console.log(
      "PASS curated popup, context, single sidebar, legacy links, inline settings, maintenance panes, palette search and launcher authorization",
    );
  } finally {
    await context.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
