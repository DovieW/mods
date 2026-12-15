const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mods-bookmark-"));
  const extension = path.join(profile, "extension");
  await fs.cp(".output/chrome-mv3", extension, { recursive: true });
  const manifestPath = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  // Supply a permission grant in this disposable browser only.
  manifest.permissions.push("bookmarks");
  manifest.optional_permissions = manifest.optional_permissions.filter(
    (permission) => permission !== "bookmarks",
  );
  // Simulate Chrome exposing the optional API after the worker has started.
  // The packaged worker then operates on real bookmark data in this profile.
  await fs.writeFile(
    path.join(extension, "late-bookmark-access.js"),
    `
const bookmarkApi = chrome.bookmarks;
Object.defineProperty(chrome, "bookmarks", {
  value: undefined, configurable: true, enumerable: false,
});
importScripts("background.js");
Object.defineProperty(chrome, "bookmarks", {
  value: bookmarkApi, configurable: true, enumerable: true,
});
`,
  );
  manifest.background.service_worker = "late-bookmark-access.js";
  manifest.host_permissions = ["http://127.0.0.1/*"];
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<title>Fixture ${request.url}</title><p>Local page</p>`);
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
    const id = new URL(worker.url()).host;
    const controls = await context.newPage();
    await controls.goto(`chrome-extension://${id}/popup.html`);
    const page = await context.newPage();
    await page.goto(base + "/source");
    const setup = await worker.evaluate(async (url) => {
      await chrome.storage.sync.set({ "mods.ui.v1.placement": "centered" });
      const [root] = await chrome.bookmarks.getTree();
      const parentId = root.children[0].id;
      const projects = await chrome.bookmarks.create({
        parentId,
        title: "Projects",
      });
      const archive = await chrome.bookmarks.create({
        parentId,
        title: "Archive",
      });
      const folder = await chrome.bookmarks.create({
        parentId: projects.id,
        title: "Travel",
      });
      await chrome.bookmarks.create({ parentId: archive.id, title: "Travel" });
      const other = await chrome.bookmarks.create({
        parentId: projects.id,
        title: "Bird notes",
        url,
      });
      return { folder: folder.id, bookmark: other.id };
    }, base + "/migration/tern");

    const launch = async (command, surface = page) => {
      await surface.bringToFront();
      const result = await controls.evaluate(
        (command) =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "run-command",
            command,
          }),
        command,
      );
      assert.equal(result.ok, true);
      await surface
        .locator("#browser-mods-launcher")
        .waitFor({ state: "attached" });
      for (let attempt = 0; attempt < 80; attempt++) {
        const frame = surface
          .frames()
          .find((item) => item.url().includes("/launcher.html"));
        if (frame) return frame;
        await surface.waitForTimeout(25);
      }
      throw Error("Centered bookmark picker did not attach");
    };
    const readChildren = () =>
      worker.evaluate(
        (folder) => chrome.bookmarks.getChildren(folder),
        setup.folder,
      );
    let frame = await launch("save-bookmark");
    let input = frame.getByRole("combobox", { name: "Search folders" });
    await input.fill("projects travel");
    await frame.getByRole("option", { name: /Travel.*Projects/ }).waitFor();
    assert.equal(
      await frame.getByRole("button", { name: "Back", exact: true }).count(),
      0,
    );
    await input.press("Shift+F10");
    await frame.getByRole("menuitem", { name: "Copy folder path" }).waitFor();
    await page.keyboard.press("Escape");
    await frame.getByRole("menu").waitFor({ state: "hidden" });
    await input.focus();
    await page.keyboard.press("Escape");
    await page.locator("#browser-mods-launcher").waitFor({ state: "detached" });
    frame = await launch("open-bookmark");
    input = frame.getByRole("combobox");
    await input.fill("Bird");
    await frame
      .getByRole("button", { name: "More actions for Bird notes" })
      .click();
    await frame.getByRole("menuitem", { name: "Copy domain" }).waitFor();
    await frame.getByRole("menuitem", { name: "Copy URL" }).waitFor();
    await page.keyboard.press("Escape");
    await frame.getByRole("menu").waitFor({ state: "hidden" });
    await input.focus();
    await page.keyboard.press("Escape");
    await page.locator("#browser-mods-launcher").waitFor({ state: "detached" });
    frame = await launch("open-palette");
    input = frame.getByRole("combobox");
    await input.fill("save bookmark");
    await frame
      .getByRole("option", { name: /Save bookmark/ })
      .first()
      .click();
    input = frame.getByRole("combobox", { name: "Search folders" });
    await input.fill("projects travel");
    await input.press("Escape");
    await frame.getByRole("combobox", { name: "Search Browser Mods" }).focus();
    await page.keyboard.press("Escape");
    await page.locator("#browser-mods-launcher").waitFor({ state: "detached" });
    frame = await launch("save-bookmark");
    input = frame.getByRole("combobox");
    await input.fill("projects travel");
    await frame.getByRole("option", { name: /Travel.*Projects/ }).waitFor();
    await worker.evaluate(() =>
      chrome.storage.session.set({
        lastError: { command: "bookmark", code: "action_failed" },
      }),
    );
    await input.press("Enter");
    await page.locator("#browser-mods-launcher").waitFor({ state: "detached" });
    assert.deepEqual(
      (await readChildren()).map(({ url }) => url),
      [base + "/source"],
    );
    assert.equal(
      await worker.evaluate(async () => {
        return (await chrome.storage.session.get("lastError")).lastError;
      }),
      undefined,
    );

    frame = await launch("save-bookmark");
    input = frame.getByRole("combobox", { name: "Search folders" });
    await frame.getByRole("option").first().waitFor();
    assert.match(await frame.getByRole("option").first().innerText(), /Travel/);
    await input.press("Enter");
    await page.locator("#browser-mods-launcher").waitFor({ state: "detached" });
    assert.equal((await readChildren()).length, 1);

    const later = await context.newPage();
    await later.goto(base + "/later");
    frame = await launch("save-bookmark", later);
    await frame
      .getByRole("combobox", { name: "Search folders" })
      .fill("archive travel");
    await frame.getByRole("option", { name: /Travel.*Archive/ }).click();
    await later
      .locator("#browser-mods-launcher")
      .waitFor({ state: "detached" });
    await later.close();

    frame = await launch("save-bookmark");
    const recentFolders = frame.getByRole("option");
    await recentFolders.first().waitFor();
    assert.equal(await recentFolders.count(), 2);
    assert.match(
      await recentFolders.first().innerText(),
      /Travel[\s\S]*Archive$/,
    );
    assert.match(
      await recentFolders.nth(1).innerText(),
      /Travel[\s\S]*Projects$/,
    );
    const screenshots = process.env.MODS_BOOKMARK_SCREENSHOTS;
    if (screenshots) {
      await fs.mkdir(screenshots, { recursive: true });
      await page.screenshot({ path: path.join(screenshots, "quick-add.png") });
    }
    await frame.getByRole("button", { name: "Open", exact: true }).click();
    input = frame.getByRole("combobox", { name: "Search bookmarks" });
    await input.waitFor();
    const recentBookmarks = frame.getByRole("option");
    await recentBookmarks.first().waitFor();
    assert.equal(await recentBookmarks.count(), 2);
    assert.match(
      await recentBookmarks.first().innerText(),
      /Fixture \/later[\s\S]*Archive \/ Travel$/,
    );
    assert.match(
      await recentBookmarks.nth(1).innerText(),
      /Fixture \/source[\s\S]*Projects \/ Travel$/,
    );
    if (screenshots) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: path.join(screenshots, "quick-open.png") });
      await page.setViewportSize({ width: 1280, height: 720 });
    }
    await input.fill("migration tern");
    await frame.getByText("No matches.", { exact: true }).waitFor();
    await worker.evaluate(() =>
      chrome.storage.sync.set({ "mods.ui.v1.bookmarkSearchUrls": true }),
    );
    await frame.getByRole("option", { name: /Bird notes/ }).waitFor();
    const opened = context.waitForEvent("page");
    await input.press("Control+Enter");
    const nearby = await opened;
    await nearby.waitForURL(base + "/migration/tern");
    assert.equal(page.url(), base + "/source");
    const order = await worker.evaluate(() =>
      chrome.tabs.query({ currentWindow: true }),
    );
    const originIndex = order.find((tab) => tab.url.endsWith("/source")).index;
    assert.equal(
      order.find((tab) => tab.url.endsWith("/migration/tern")).index,
      originIndex + 1,
    );
    await nearby.close();

    await worker.evaluate(() =>
      chrome.storage.sync.set({
        "mods.ui.v1.searchMode": ["Actions", "Settings", "Bookmarks"],
      }),
    );
    frame = await launch("open-palette");
    input = frame.getByRole("combobox", { name: "Search Browser Mods" });
    await input.fill("Bird notes");
    const mixedOpen = context.waitForEvent("page");
    await frame
      .getByRole("option", { name: /Bird notes/ })
      .click({ modifiers: ["Control"] });
    const mixed = await mixedOpen;
    await mixed.waitForURL(base + "/migration/tern");
    await mixed.close();
    frame = await launch("open-palette");
    await frame
      .getByRole("combobox", { name: "Search Browser Mods" })
      .fill("sort tabs");
    const sortOpen = context.waitForEvent("page");
    await frame
      .getByRole("option", { name: /^Sort Tabs$/ })
      .first()
      .click({ modifiers: ["Control", "Shift"] });
    const sort = await sortOpen;
    await sort.waitForURL(/options.html#Sort%20Tabs/);
    await sort.close();
    frame = await launch("open-palette");
    await frame
      .getByRole("combobox", { name: "Search Browser Mods" })
      .fill("Playback overlay");
    await frame
      .getByRole("option", { name: /Playback overlay/ })
      .first()
      .click();
    await page.waitForURL(/options.html#Playback%20Speed/);
    await page.goto(base + "/source");
    const trailing = await context.newPage();
    await trailing.goto(base + "/trailing");
    frame = await launch("open-bookmark");
    input = frame.getByRole("combobox", { name: "Search bookmarks" });
    await input.fill("bird");
    await frame.getByRole("option", { name: /Bird notes/ }).waitFor();
    const endOpened = context.waitForEvent("page");
    await input.press("Control+Shift+Enter");
    const atEnd = await endOpened;
    await atEnd.waitForURL(base + "/migration/tern");
    const endOrder = await worker.evaluate(() =>
      chrome.tabs.query({ currentWindow: true }),
    );
    assert.equal(endOrder.at(-1).url, base + "/migration/tern");
    await atEnd.close();

    frame = await launch("open-bookmark");
    input = frame.getByRole("combobox", { name: "Search bookmarks" });
    await input.fill("bird");
    await frame.getByRole("option", { name: /Bird notes/ }).waitFor();
    await input.press("Enter").catch((error) => {
      if (!/frame was detached|navigat/i.test(error.message)) throw error;
    });
    await page.waitForURL(base + "/migration/tern");

    const options = await context.newPage();
    await options.goto(
      `chrome-extension://${id}/options.html#Quick%20Bookmark`,
    );
    const denied = await options.evaluate(
      ({ bookmark, url }) =>
        chrome.runtime.sendMessage({
          target: "background",
          type: "bookmark",
          request: {
            source: { id: 1, url },
            bookmarkId: bookmark,
            placement: "current",
          },
        }),
      { bookmark: setup.bookmark, url: base + "/source" },
    );
    assert.deepEqual(denied, { ok: false, code: "invalid_target" });

    for (const scope of ["folders", "bookmarks"]) {
      const popup = await context.newPage();
      await worker.evaluate(
        (scope) => chrome.storage.session.set({ "mods.palette.open": scope }),
        scope,
      );
      await popup.goto(`chrome-extension://${id}/popup.html`);
      await popup.getByRole("combobox", { name: `Search ${scope}` }).waitFor();
      const openedOptions = context.waitForEvent("page");
      await popup.getByRole("button", { name: "Options", exact: true }).click();
      const bookmarkOptions = await openedOptions;
      await bookmarkOptions
        .getByRole("heading", { name: "Quick Bookmark", exact: true })
        .waitFor();
      await bookmarkOptions.close();
      await popup.close();
    }
    console.log(
      "PASS Quick Bookmark works with late API access, clears errors on success, searches and opens bookmarks, and links to its Options pane",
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
