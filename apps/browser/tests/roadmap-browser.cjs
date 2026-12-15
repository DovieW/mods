const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { stopWorker } = require("./browser-worker.cjs");

async function until(read, predicate, reason, timeout = 8_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 45));
  }
  throw Error(reason);
}

async function select(page, label, option) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page
    .getByRole("option", { name: option, exact: typeof option === "string" })
    .click();
}

async function saveCleanup(options, base) {
  await options.getByRole("button", { name: "Add query cleanup" }).click();
  await select(options, "URL rule match type", "URL prefix");
  await options.getByLabel("Matching URL").fill(base + "/clean");
  await options
    .getByLabel("Parameter names to remove")
    .fill("utm_source, keep");
  await options.getByLabel("Parameter names to keep").fill("keep");
  await options.getByRole("button", { name: "Save URL rule" }).click();
  await options.getByText("URL rule saved.").waitFor();
}

async function saveRedirect(options, source, destination) {
  await options.getByRole("button", { name: "Add redirect" }).click();
  await select(options, "URL rule match type", "Exact URL");
  await options.getByLabel("Matching URL").fill(source);
  await options.getByLabel("Destination URL").fill(destination);
  await options.getByRole("button", { name: "Save URL rule" }).click();
}

async function capture(page, name) {
  const directory = process.env.MODS_ROADMAP_SCREENSHOTS;
  if (!directory) return;
  await fs.mkdir(directory, { recursive: true });
  await page.screenshot({ path: path.join(directory, name + ".png") });
}

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-roadmap-"));
  const hits = new Map();
  let holdCleanup = true;
  let heldCleanup;
  const server = http.createServer((request, response) => {
    hits.set(request.url, (hits.get(request.url) ?? 0) + 1);
    const url = new URL(request.url, "http://fixture.test");
    if (/^\/icon-(original|custom|updated)\.svg$/.test(url.pathname)) {
      response.setHeader("Content-Type", "image/svg+xml");
      response.end(
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="blue"/></svg>',
      );
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    if (holdCleanup && /^\/clean\?keep=(first|second)$/.test(request.url)) {
      heldCleanup = response;
      return;
    }
    response.end(`${url.pathname === "/favicon-test" ? '<link rel="icon" href="/icon-original.svg">' : ""}<title>${url.pathname.slice(1) || "fixture"}</title>
      <a href="/opened" target="_blank">Open another tab</a>
      <button onclick="window.open('/script-tab')">Open scripted tab</button>
      <button onclick="window.open('/script-window', 'test-popup', 'popup,width=360,height=340')">Open scripted window</button>
      <a href="/link-before">Same-site link</a>
      <a href="/link-before" referrerpolicy="no-referrer">Privacy-sensitive link</a>
      <p id="term">alpha</p><p>alpha Alpha alphabet</p>`);
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const extension = path.join(root, "extension");
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    // Headless Chrome can't approve the permission dialog. Only this fixture
    // grants site and bookmark access ahead of time.
    const manifestFile = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
    manifest.host_permissions = ["*://127.0.0.1/*", "https://chatgpt.com/*"];
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (permission) => permission !== "bookmarks",
    );
    manifest.permissions.push("bookmarks");
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        viewport: { width: 1280, height: 880 },
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    context.setDefaultTimeout(9_000);
    await context.route("https://chatgpt.com/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: route.request().url().endsWith("/roadmap-two")
          ? `<title>Chat fixture</title>
             <button type="button" aria-label="Stop">Other control</button>
             <form data-chatgpt-composer data-thread-find-composer="true" data-composer-placement="bottom">
               <div data-composer-input><div contenteditable="true"></div></div>
               <button type="submit" id="compose" aria-label="Send"></button>
             </form>`
          : `<title>Chat fixture</title><form id="composer-background"><textarea id="prompt-textarea"></textarea><button type="button" id="compose" data-testid="send-button">Send</button></form>`,
      }),
    );
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;
    const ext = `chrome-extension://${id}/`;
    const options = await context.newPage();
    const routeOptions = (page, control) =>
      options.goto(
        ext +
          "options.html#" +
          encodeURIComponent(control ? `${page}|${control}` : page),
      );
    const routes = async () =>
      worker.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
    const scripts = async () =>
      worker.evaluate(() => chrome.scripting.getRegisteredContentScripts());
    const findTabs = (url) =>
      worker.evaluate((url) => chrome.tabs.query({ url }), url);
    const waitTab = (url) =>
      until(
        () => findTabs(url),
        (tabs) => tabs.some((tab) => tab.status === "complete"),
        `Tab for ${url} did not finish`,
      );
    const openTab = (url) =>
      worker.evaluate((url) => chrome.tabs.create({ url, active: false }), url);

    assert.equal((await routes()).length, 0);
    assert.ok(
      !(await scripts()).some(({ id }) =>
        /selection-highlight|chatgpt-activity|link-opening-rules/.test(id),
      ),
    );
    const titled = await context.newPage();
    await titled.goto(base + "/renamed");
    await routeOptions("URL rules");
    await options.getByRole("button", { name: "Add tab title rule" }).click();
    await options.getByLabel("Matching URL").fill(base + "/renamed");
    await options.getByLabel("Tab title", { exact: true }).fill("Work portal");
    await options.getByLabel("Example URL").fill(base + "/renamed");
    await options.getByRole("button", { name: "Preview URL result" }).click();
    await options.locator("dd").getByText("Work portal").waitFor();
    await options.getByRole("button", { name: "Save URL rule" }).click();
    await titled.waitForFunction(() => document.title === "Work portal");
    await titled.evaluate(() => {
      document.title = "Site updated";
    });
    await titled.waitForFunction(() => document.title === "Work portal");
    await options
      .getByRole("button", {
        name: "Disable " + base + "/renamed",
        exact: true,
      })
      .click();
    await titled.waitForFunction(() => document.title === "Site updated");
    await options
      .getByRole("button", { name: "Remove " + base + "/renamed", exact: true })
      .click();
    await titled.close();

    const faviconTab = await context.newPage();
    const faviconAddress = base + "/favicon-test";
    const waitForIcon = (file, address = faviconAddress) =>
      until(
        () => findTabs(address),
        (tabs) => tabs.some((tab) => tab.favIconUrl === base + file),
        `Chrome did not report ${file} for ${address}`,
      );
    await faviconTab.goto(faviconAddress);
    await waitForIcon("/icon-original.svg");
    await options.getByRole("button", { name: "Add favicon rule" }).click();
    await select(options, "URL rule match type", "Exact URL");
    await options.getByLabel("Matching URL").fill(faviconAddress);
    await options
      .getByLabel("Favicon image URL")
      .fill(base + "/icon-custom.svg");
    await capture(options, "url-rule-favicon");
    await options.getByRole("button", { name: "Save URL rule" }).click();
    await waitForIcon("/icon-custom.svg");
    await faviconTab.evaluate(() => {
      const link = document.createElement("link");
      link.rel = "shortcut icon";
      link.href = "/icon-updated.svg";
      document.head.append(link);
    });
    await faviconTab.waitForFunction(
      () => document.querySelectorAll('link[rel~="icon"]').length === 1,
    );
    await waitForIcon("/icon-custom.svg");
    await faviconTab.evaluate(() =>
      history.pushState({}, "", "/other-favicon-path"),
    );
    await waitForIcon("/icon-updated.svg", base + "/other-favicon-path");
    await faviconTab.evaluate(() => history.back());
    await waitForIcon("/icon-custom.svg");
    await options
      .getByRole("button", { name: "Remove " + faviconAddress, exact: true })
      .click();
    await waitForIcon("/icon-updated.svg");
    await faviconTab.close();

    await options.getByRole("button", { name: "Add query cleanup" }).click();
    await select(options, "URL rule match type", "URL prefix");
    await options.getByLabel("Matching URL").fill(base + "/prefix-clean");
    await select(options, "Query cleanup mode", "Parameter prefixes");
    await options.getByLabel("Parameter prefixes to remove").fill("utm_");
    await options.getByRole("button", { name: "Save URL rule" }).click();
    await options.getByText("URL rule saved.", { exact: true }).waitFor();
    const prefixTab = await context.newPage();
    await prefixTab.goto(
      base +
        "/prefix-clean?utm_first=A%26B&keep=A%20B&utm_other&sort=%2F&utm_last=1#anchor",
    );
    assert.equal(
      prefixTab.url(),
      base + "/prefix-clean?keep=A%20B&sort=%2F#anchor",
    );
    await prefixTab.goto(base + "/prefix-clean?utm_first=3&utm_other#anchor");
    assert.equal(prefixTab.url(), base + "/prefix-clean#anchor");
    await options
      .getByRole("button", {
        name: "Remove " + base + "/prefix-clean",
        exact: true,
      })
      .click();
    await prefixTab.close();
    await options.getByRole("button", { name: "Add redirect" }).click();
    await options.getByLabel("Matching URL").fill(base + "/link-before");
    await options.getByLabel("Destination URL").fill(base + "/link-after");
    await select(options, "Run this rule", "On same-site links only");
    await options.getByRole("button", { name: "Save URL rule" }).click();
    await options.getByText("URL rule saved.", { exact: true }).waitFor();
    const linkTriggerPage = await context.newPage();
    await linkTriggerPage.goto(base + "/link-before");
    assert.equal(linkTriggerPage.url(), base + "/link-before");
    await linkTriggerPage.goto(base + "/link-trigger-source");
    const originalRequests = hits.get("/link-before");
    await Promise.all([
      linkTriggerPage.waitForURL(base + "/link-after"),
      linkTriggerPage
        .getByRole("link", { name: "Same-site link", exact: true })
        .click(),
    ]);
    assert.equal(hits.get("/link-before"), originalRequests);
    await linkTriggerPage
      .getByRole("link", { name: "Privacy-sensitive link" })
      .click();
    await linkTriggerPage.waitForURL(base + "/link-before");
    await options
      .getByRole("button", {
        name: "Remove " + base + "/link-before",
        exact: true,
      })
      .click();
    await linkTriggerPage.close();
    const loaded = await context.newPage();
    const secondLoaded = await context.newPage();
    const unmatched = await context.newPage();
    const original = base + "/clean?keep=first&utm_source=live#section";
    const originalSecond = base + "/clean?keep=second&utm_source=live";
    const updated = base + "/clean?keep=first#section";
    const updatedSecond = base + "/clean?keep=second";
    const untouched = base + "/unmatched?utm_source=live";
    await loaded.goto(original);
    await secondLoaded.goto(originalSecond);
    await unmatched.goto(untouched);
    await options.bringToFront();
    await routeOptions("URL rules");
    await saveCleanup(options, base);
    const cleanup = options.getByRole("listitem").filter({
      has: options.getByText(base + "/clean", { exact: true }),
    });
    await loaded.bringToFront();
    assert.equal(
      await loaded.evaluate(async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return location.href;
      }),
      original,
    );
    await options.bringToFront();
    const loadSettingsKey = "mods.tabLoad.v1";
    await worker.evaluate(
      (key) => chrome.storage.local.set({ [key]: { limit: 1, pause: 1 } }),
      loadSettingsKey,
    );
    await cleanup.getByRole("button", { name: /^Run on open tabs/ }).click();
    await options
      .getByRole("status")
      .getByText("Applied to 1 tab. Waiting to update 1 tab.", { exact: true })
      .waitFor();
    await until(
      () => heldCleanup,
      Boolean,
      "The first tab update did not start",
    );
    const deferred = await stopWorker(context, options, id);
    try {
      holdCleanup = false;
      heldCleanup.end("<title>Cleaned</title>");
      await loaded.waitForURL(updated);
      await secondLoaded.waitForURL(updatedSecond);
      assert.equal(deferred.restarts(), 1);
    } finally {
      await deferred.close();
    }
    assert.equal(unmatched.url(), untouched);
    await cleanup.getByRole("button", { name: /^Run on open tabs/ }).click();
    await options.getByText("No matching loaded tabs to update.").waitFor();
    await worker.evaluate(
      (key) => chrome.storage.local.remove(key),
      loadSettingsKey,
    );

    // Same-document URL changes bypass request-time rules. The activation
    // option handles that already-loaded address when a tab is selected.
    await loaded.evaluate(
      (url) => history.replaceState(null, "", url),
      original,
    );
    const editCleanup = cleanup.getByRole("button", { name: /^Edit / });
    await editCleanup.click();
    const activate = options.getByRole("checkbox", {
      name: "Also run when a loaded tab becomes active",
    });
    assert.equal(await activate.isChecked(), false);
    await activate.focus();
    await options.keyboard.press("Space");
    assert.equal(await activate.isChecked(), true);
    await capture(options, "url-rules-activation-editor");
    await options.getByRole("button", { name: "Save URL rule" }).click();
    await cleanup.getByText("On navigation and tab activation").waitFor();
    const stopped = await stopWorker(context, options, id);
    try {
      await loaded.bringToFront();
      await loaded.waitForURL(updated);
      assert.equal(stopped.restarts(), 1);
    } finally {
      await stopped.close();
    }
    await options.bringToFront();
    await loaded.evaluate(
      (url) => history.replaceState(null, "", url),
      original,
    );
    await cleanup.getByRole("button", { name: /^Disable / }).click();
    await cleanup.getByText("Disabled", { exact: true }).waitFor();
    await loaded.bringToFront();
    assert.equal(
      await loaded.evaluate(async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return location.href;
      }),
      original,
    );
    await options.bringToFront();
    await cleanup.getByRole("button", { name: /^Enable / }).click();
    await cleanup.getByText("On navigation and tab activation").waitFor();
    await loaded.close();
    await secondLoaded.close();
    await unmatched.close();
    console.log(
      "PASS URL rules apply to loaded tabs, respect the load limit, survive a worker restart and stop when disabled",
    );
    const example =
      base + "/clean?keep=one&utm_source=A%2BB&keep=two%2b&space=a+b";
    const stripped = base + "/clean?keep=one&keep=two%2b&space=a+b";
    await options.getByLabel("Example URL").fill(example);
    await options.getByRole("button", { name: "Preview URL result" }).click();
    await options.getByText(stripped, { exact: true }).waitFor();
    await saveRedirect(options, base + "/from", example);
    await options.getByText("URL rule saved.").waitFor();
    const linkPage = await context.newPage();
    await linkPage.goto(base + "/from");
    assert.equal(linkPage.url(), stripped);
    assert.equal(hits.get("/from") ?? 0, 0);
    assert.equal(
      hits.get("/clean?keep=one&utm_source=A%2BB&keep=two%2b&space=a+b") ?? 0,
      0,
    );
    await saveRedirect(options, stripped, base + "/from");
    await options
      .getByRole("alert")
      .filter({ hasText: "could loop" })
      .waitFor();
    await options.getByRole("button", { name: "Cancel", exact: true }).click();
    await capture(options, "url-rules-desktop");
    await options.setViewportSize({ width: 450, height: 780 });
    assert.ok(
      await options.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await capture(options, "url-rules-narrow");
    await options.setViewportSize({ width: 1280, height: 880 });
    await options
      .getByRole("button", { name: `Disable ${base}/from`, exact: true })
      .click();
    await options
      .getByRole("button", { name: `Enable ${base}/from`, exact: true })
      .waitFor();
    await linkPage.goto(base + "/from");
    assert.equal(linkPage.url(), base + "/from");
    await options.getByRole("button", { name: "Add query cleanup" }).click();
    await select(options, "URL rule match type", "URL prefix");
    await options.getByLabel("Matching URL").fill(base + "/drop-query");
    await select(options, "Query cleanup mode", "Entire query string");
    await options.getByRole("button", { name: "Save URL rule" }).click();
    await options.getByText("URL rule saved.").waitFor();
    await linkPage.goto(base + "/drop-query?a=1&b=two");
    assert.equal(linkPage.url(), base + "/drop-query");
    console.log(
      "PASS redirect, named parameter stripping, preview, loop rejection and disable",
    );

    const existingPinTarget = await context.newPage();
    const pinSource = base + "/pin";
    await existingPinTarget.goto(pinSource + "/inbox");
    await options.bringToFront();
    await routeOptions("Pin rules");
    await options.getByRole("button", { name: "Add pin rule" }).click();
    await select(options, "Pin rule match type", "URL path");
    await options.getByLabel("Matching URL").fill(pinSource);
    const pinOnLoad = options.getByRole("checkbox", {
      name: "Pin when a tab loads or its URL changes",
    });
    const pinOnActivate = options.getByRole("checkbox", {
      name: "Pin when a loaded tab becomes active",
    });
    assert.equal(await pinOnLoad.isChecked(), true);
    assert.equal(await pinOnActivate.isChecked(), false);
    await capture(options, "pin-rule-editor");
    await options.getByRole("button", { name: "Save pin rule" }).click();
    await options.getByText("Pin rule saved.").waitFor();
    const pinStatus = async (url) => (await waitTab(url))[0].pinned;
    assert.equal(await pinStatus(existingPinTarget.url()), false);
    await options
      .getByRole("button", { name: "Run on open tabs for " + pinSource })
      .click();
    await options.getByText("Pinned 1 tab.").waitFor();
    assert.equal(await pinStatus(existingPinTarget.url()), true);

    const nextPinTarget = await context.newPage();
    await nextPinTarget.goto(pinSource + "other");
    assert.equal(await pinStatus(nextPinTarget.url()), false);
    await nextPinTarget.goto(pinSource + "/next");
    await until(
      () => pinStatus(nextPinTarget.url()),
      Boolean,
      "Navigation did not pin the tab",
    );
    await routeOptions("Rules");
    await options.getByLabel("Destination URL").fill(pinSource + "/next");
    await options
      .getByRole("button", { name: "Test URL", exact: true })
      .click();
    await options.getByText("Matching pin rules would pin this tab.").waitFor();

    await options.bringToFront();
    await routeOptions("Pin rules");
    const pinRow = options.getByRole("listitem").filter({
      has: options.getByText(pinSource, { exact: true }),
    });
    await pinRow.getByRole("button", { name: /^Edit / }).click();
    await pinOnLoad.click();
    await pinOnActivate.focus();
    await options.keyboard.press("Space");
    await options.getByRole("button", { name: "Save pin rule" }).click();
    await pinRow.getByText("On tab activation", { exact: true }).waitFor();
    await options.setViewportSize({ width: 450, height: 780 });
    assert.ok(
      await options.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await capture(options, "pin-rules-narrow");
    await options.setViewportSize({ width: 1280, height: 880 });
    const activated = await openTab(pinSource + "/activate");
    assert.equal(await pinStatus(pinSource + "/activate"), false);
    const stoppedForPinning = await stopWorker(context, options, id);
    try {
      await options.evaluate(
        (tabId) => chrome.tabs.update(tabId, { active: true }),
        activated.id,
      );
      await until(
        () => pinStatus(pinSource + "/activate"),
        Boolean,
        "Activation did not pin the tab",
      );
      assert.equal(stoppedForPinning.restarts(), 1);
    } finally {
      await stoppedForPinning.close();
    }
    await options.bringToFront();
    await pinRow.getByRole("button", { name: /^Disable / }).click();
    await pinRow.getByText("Disabled", { exact: true }).waitFor();
    await pinRow.getByRole("button", { name: /^Remove / }).click();
    await options.getByText("No pin rules yet.").waitFor();
    assert.equal(await pinStatus(pinSource + "/activate"), true);
    await worker.evaluate((tabId) => chrome.tabs.remove(tabId), activated.id);
    await existingPinTarget.close();
    await nextPinTarget.close();
    console.log(
      "PASS pin rules run on open tabs, preview scopes, load and activation triggers, worker restart and removal",
    );

    await routeOptions("Link opening rules");
    await options.getByLabel("Source site hostname").fill("127.0.0.1");
    await options.getByRole("button", { name: "Save site override" }).click();
    await until(
      scripts,
      (items) =>
        items.some(({ id }) => id === "browser-mods-link-opening-rules"),
      "Background rules were not registered",
    );
    await linkPage.goto(base + "/opener");
    await linkPage.bringToFront();
    const opened = context.waitForEvent("page");
    await linkPage.getByRole("link", { name: "Open another tab" }).click();
    const background = await opened;
    await background.waitForURL(base + "/opened");
    assert.equal((await waitTab(base + "/opened"))[0].active, false);
    assert.equal((await waitTab(base + "/opener"))[0].active, true);
    async function openFromScript(name, url) {
      await linkPage.bringToFront();
      const pending = context.waitForEvent("page");
      await linkPage.getByRole("button", { name, exact: true }).click();
      const newPage = await pending;
      await newPage.waitForURL(base + url);
      return newPage;
    }
    const beforeOptIn = await openFromScript(
      "Open scripted tab",
      "/script-tab",
    );
    assert.equal((await waitTab(base + "/script-tab"))[0].active, true);
    await beforeOptIn.close();
    await options.bringToFront();
    await options.getByLabel("Source site hostname").fill("127.0.0.1");
    await options
      .getByRole("checkbox", {
        name: "Also return to this site after it opens a tab",
      })
      .check();
    await options.getByRole("button", { name: "Save site override" }).click();
    await options
      .getByText("127.0.0.1 · Background · Returns focus after opening")
      .waitFor();
    await capture(options, "background-tab-rule");
    const scriptTab = await openFromScript("Open scripted tab", "/script-tab");
    await until(
      () => findTabs(base + "/opener"),
      (tabs) => tabs[0]?.active,
      "Script-opened tab did not return focus",
    );
    assert.equal((await waitTab(base + "/script-tab"))[0].active, false);
    assert.equal(await scriptTab.evaluate(() => !!window.opener), true);
    await scriptTab.close();
    const scriptWindow = await openFromScript(
      "Open scripted window",
      "/script-window",
    );
    const [popupTab] = await waitTab(base + "/script-window");
    const [openerTab] = await waitTab(base + "/opener");
    assert.notEqual(popupTab.windowId, openerTab.windowId);
    assert.equal(await scriptWindow.evaluate(() => !!window.opener), true);
    assert.equal(
      await worker.evaluate(
        async (id) => (await chrome.windows.get(id)).focused,
        popupTab.windowId,
      ),
      true,
    );
    await scriptWindow.close();
    await options.bringToFront();
    await options
      .getByRole("button", { name: "Remove override for 127.0.0.1" })
      .click();
    await until(
      scripts,
      (items) =>
        !items.some(({ id }) => id === "browser-mods-link-opening-rules"),
      "Background rules remained registered after teardown",
    );
    const afterRemoval = await openFromScript(
      "Open scripted tab",
      "/script-tab",
    );
    assert.equal((await waitTab(base + "/script-tab"))[0].active, true);
    await afterRemoval.close();
    await options.bringToFront();
    console.log(
      "PASS per-site background links, opt-in scripted-tab focus, separate windows, and teardown",
    );

    const scheduled = await openTab(base + "/scheduled");
    await waitTab(base + "/scheduled");
    await routeOptions("Tab Discarder", "tab-reload-actions");
    await options
      .getByRole("searchbox", { name: "Title contains" })
      .fill("scheduled");
    let row = options.getByRole("checkbox", { name: "Select scheduled" });
    await row.check();
    await options.getByRole("button", { name: "Reload selected" }).click();
    await options.getByText("1 queued for reload.", { exact: true }).waitFor();
    await until(
      async () => hits.get("/scheduled"),
      (count) => count >= 2,
      "Reload did not send a second request",
    );
    assert.equal((await waitTab(base + "/scheduled"))[0].active, false);
    await row.check();
    await options.getByRole("button", { name: "Activate selected" }).click();
    await until(
      () => findTabs(base + "/scheduled"),
      (tabs) => tabs[0]?.active,
      "Selected tab did not activate",
    );
    await options.bringToFront();
    await options.getByLabel("Refresh interval (seconds)").fill("30");
    await options
      .getByRole("button", { name: "Schedule selected tab" })
      .click();
    await options.getByText("1 scheduled tab.", { exact: true }).waitFor();
    const initialLoads = hits.get("/scheduled");
    assert.ok(
      await worker.evaluate(() => chrome.alarms.get("mods.tabRefresh")),
    );
    await capture(options, "tab-actions");

    const copies = await Promise.all([
      openTab(base + "/duplicate"),
      openTab(base + "/duplicate"),
      openTab(base + "/duplicate"),
    ]);
    await until(
      () => findTabs(base + "/duplicate"),
      (tabs) =>
        tabs.length === 3 && tabs.every(({ status }) => status === "complete"),
      "Duplicate fixture tabs did not load",
    );
    await routeOptions("Tab Discarder", "duplicate-tabs");
    await options
      .getByRole("searchbox", { name: "Title contains" })
      .fill("duplicate");
    await options
      .getByRole("checkbox", { name: "Select duplicate", exact: true })
      .first()
      .waitFor();
    await options.getByRole("button", { name: "Select all eligible" }).click();
    await options
      .getByRole("button", { name: "Close selected duplicates…" })
      .click();
    assert.equal((await findTabs(base + "/duplicate")).length, copies.length);
    await options.getByRole("button", { name: "Confirm closing tabs" }).click();
    await options.getByText("2 closed.", { exact: true }).waitFor();
    assert.equal((await findTabs(base + "/duplicate")).length, 1);
    console.log(
      "PASS reload preserves focus, activation focuses its tab, and duplicate cleanup keeps a copy",
    );

    const folderId = await worker.evaluate(async () => {
      const [bookmarks] = await chrome.bookmarks.getTree();
      return (
        await chrome.bookmarks.create({
          parentId: bookmarks.children[0].id,
          title: "Roadmap Saves",
        })
      ).id;
    });
    await routeOptions("Quick Bookmark");
    await select(options, "Instant Bookmark folder", /Roadmap Saves/);
    await options.getByText("Instant Bookmark folder saved.").waitFor();
    const controls = await context.newPage();
    await controls.goto(ext + "popup.html");
    await linkPage.bringToFront();
    for (let i = 0; i < 2; i++) {
      const saved = await controls.evaluate(() =>
        chrome.runtime.sendMessage({
          target: "background",
          type: "run-command",
          command: "instant-bookmark",
        }),
      );
      assert.deepEqual(saved, { ok: true });
    }
    const bookmarks = await worker.evaluate(
      (folder) => chrome.bookmarks.getChildren(folder),
      folderId,
    );
    assert.deepEqual(
      bookmarks.map(({ url }) => url),
      [base + "/opener"],
    );
    console.log(
      "PASS Instant Bookmark saves to the chosen folder and repeated saves keep one bookmark",
    );

    const groupFixture = await worker.evaluate(async (site) => {
      const first = await chrome.tabs.create({
        url: site + "/first-group",
        active: false,
      });
      const secondWindow = await chrome.windows.create({
        url: [site + "/outside-group", site + "/next-group"],
        focused: false,
      });
      const next = (
        await chrome.tabs.query({ windowId: secondWindow.id })
      ).find(({ index }) => index === 1);
      const firstGroup = await chrome.tabs.group({
        tabIds: [first.id],
        createProperties: { windowId: first.windowId },
      });
      const nextGroup = await chrome.tabs.group({
        tabIds: [next.id],
        createProperties: { windowId: secondWindow.id },
      });
      await chrome.tabGroups.update(firstGroup, { title: "Release Notes" });
      await chrome.tabGroups.update(nextGroup, { title: "Release Notes" });
      return { firstGroup, nextGroup, secondWindow: secondWindow.id };
    }, base);
    async function groupPicker() {
      const panel = await context.newPage();
      await worker.evaluate(() =>
        chrome.storage.session.set({ "mods.palette.open": true }),
      );
      await panel.goto(ext + "popup.html");
      await panel
        .getByRole("combobox", { name: "Search Browser Mods" })
        .fill("Find tab groups");
      await panel.getByRole("option", { name: /Find tab groups/ }).click();
      await panel.getByRole("combobox", { name: "Search groups" }).fill("rln");
      await panel
        .getByRole("option", {
          name: /Jump to Release Notes.*Possible duplicate/,
        })
        .last()
        .waitFor();
      assert.equal(
        await panel
          .getByRole("option", {
            name: /Jump to Release Notes.*Possible duplicate/,
          })
          .count(),
        2,
      );
      return panel;
    }
    const jumpPicker = await groupPicker();
    await capture(jumpPicker, "tab-groups");
    await jumpPicker
      .getByRole("option", { name: /Jump to Release Notes/ })
      .last()
      .click();
    await until(
      () =>
        worker.evaluate(
          (groupId) => chrome.tabs.query({ groupId }),
          groupFixture.nextGroup,
        ),
      (tabs) => tabs.some(({ active }) => active),
      "Group jump did not activate a member",
    );
    assert.equal(
      await worker.evaluate(
        async (id) => (await chrome.windows.get(id)).focused,
        groupFixture.secondWindow,
      ),
      true,
    );
    const newTabPicker = await groupPicker();
    await newTabPicker
      .getByRole("option", { name: /Open new tab in Release Notes/ })
      .first()
      .click();
    await until(
      () =>
        worker.evaluate(
          (groupId) => chrome.tabs.query({ groupId }),
          groupFixture.firstGroup,
        ),
      (tabs) =>
        tabs.length === 2 &&
        tabs.some(
          ({ active, url }) => active && url.startsWith("chrome://newtab"),
        ),
      "New tab was not placed in the group",
    );
    console.log(
      "PASS fuzzy cross-window group search, duplicate flags, jump and open in group",
    );

    await routeOptions("Selection highlighting");
    await options
      .getByRole("checkbox", { name: "Enable selection highlighting" })
      .check();
    await options.getByLabel("Sites to highlight on").fill("127.0.0.1");
    await options.getByRole("checkbox", { name: "Match whole words" }).check();
    await options.getByRole("checkbox", { name: "Match case" }).check();
    await options
      .getByRole("button", { name: "Save highlighting settings" })
      .click();
    await options.getByText(/Selection highlighting applies/).waitFor();
    await linkPage.goto(base + "/highlight");
    await linkPage.bringToFront();
    await linkPage.evaluate(() => {
      const range = new Range();
      range.selectNodeContents(document.querySelector("#term"));
      const selected = document.getSelection();
      selected.removeAllRanges();
      selected.addRange(range);
    });
    const highlight = "dovies-browser-mods-selection";
    await linkPage.waitForFunction(
      (name) => CSS.highlights.get(name)?.size === 2,
      highlight,
    );
    assert.equal(
      await linkPage.evaluate(() => document.getSelection().toString()),
      "alpha",
    );
    await linkPage.evaluate(() =>
      document.body.append(
        Object.assign(document.createElement("p"), {
          textContent: "another alpha",
        }),
      ),
    );
    await linkPage.waitForFunction(
      (name) => CSS.highlights.get(name)?.size === 3,
      highlight,
    );
    await options
      .getByRole("checkbox", { name: "Enable selection highlighting" })
      .uncheck();
    await options
      .getByRole("button", { name: "Save highlighting settings" })
      .click();
    await linkPage.waitForFunction(
      (name) => !CSS.highlights.has(name),
      highlight,
    );
    console.log(
      "PASS CSS selection highlighting preserves text and updates and clears on disable",
    );

    const chat = await context.newPage();
    const otherChat = await context.newPage();
    await chat.goto("https://chatgpt.com/c/roadmap-one");
    await otherChat.goto("https://chatgpt.com/c/roadmap-two");
    await routeOptions("ChatGPT tabs");
    const activityToggle = { name: "Show when ChatGPT is responding" };
    await options.getByRole("checkbox", activityToggle).click();
    await options
      .getByRole("checkbox", { ...activityToggle, checked: true })
      .waitFor();
    const generation = (page, testId) =>
      page
        .locator("#compose")
        .evaluate(
          (node, value) => node.setAttribute("data-testid", value),
          testId,
        );
    await generation(chat, "stop-button");
    await chat.waitForFunction(() => document.title === "◌ Chat fixture");
    assert.equal(await otherChat.title(), "Chat fixture");
    // Simulate another title writer. Interrupt runaway loops so regressions
    // fail with the observed titles instead of hanging the renderer.
    const titleChanges = (mode) =>
      chat.evaluate(async (mode) => {
        const changes = [];
        let lastEcho;
        const observer = new MutationObserver(() => {
          const title = document.title;
          changes.push(title);
          if (changes.length >= 20) {
            observer.disconnect();
            document.title = "Loop interrupted";
          } else if (
            title.startsWith("◌ ") &&
            mode === "echo" &&
            title !== lastEcho
          ) {
            lastEcho = title + "!";
            document.title = lastEcho;
          } else if (title.startsWith("◌ ") && mode === "reset") {
            document.title = "Page title";
          }
        });
        observer.observe(document.head.querySelector("title"), {
          childList: true,
          characterData: true,
          subtree: true,
        });
        document.title = mode === "blank" ? "" : "Page title";
        await new Promise((resolve) => setTimeout(resolve, 0));
        observer.disconnect();
        return changes;
      }, mode);
    assert.deepEqual(await titleChanges("echo"), [
      "Page title",
      "◌ Page title",
      "◌ Page title!",
    ]);
    await generation(chat, "send-button");
    await chat.waitForFunction(() => document.title === "Page title!");
    await generation(chat, "stop-button");
    await chat.waitForFunction(() => document.title === "◌ Page title!");
    assert.deepEqual(await titleChanges("blank"), ["", "◌"]);
    await generation(chat, "send-button");
    await chat.waitForFunction(() => document.title === "");
    await generation(chat, "stop-button");
    await chat.waitForFunction(() => document.title === "◌");
    const reset = await titleChanges("reset");
    assert.ok(reset.length > 1 && reset.length < 20, JSON.stringify(reset));
    assert.equal(await chat.title(), "Page title");
    await generation(chat, "send-button");
    await generation(chat, "stop-button");
    await chat.evaluate(() => {
      document.title = "New conversation name";
    });
    await chat.waitForFunction(
      () => document.title === "◌ New conversation name",
    );
    await routeOptions("URL rules");
    await options.getByRole("button", { name: "Add tab title rule" }).click();
    const conversation = "https://chatgpt.com/c/roadmap-one";
    await options.getByLabel("Matching URL").fill(conversation);
    await options
      .getByLabel("Tab title", { exact: true })
      .fill("Release   chat");
    await options.getByRole("button", { name: "Save URL rule" }).click();
    await chat.waitForFunction(() => document.title === "◌ Release chat");
    await generation(chat, "send-button");
    await chat.waitForFunction(() => document.title === "Release chat");
    await options
      .getByRole("button", { name: "Remove " + conversation, exact: true })
      .click();
    await chat.waitForFunction(
      () => document.title === "New conversation name",
    );
    await routeOptions("ChatGPT tabs");
    await generation(chat, "send-button");
    await chat.waitForFunction(
      () => document.title === "New conversation name",
    );
    await generation(chat, "stop-generating-button");
    await chat.waitForFunction(
      () => document.title === "◌ New conversation name",
    );
    const modernSubmit = otherChat.locator("#compose");
    await modernSubmit.evaluate((submit) => {
      submit.setAttribute("type", "button");
      submit.setAttribute("aria-label", "Stop");
    });
    await otherChat.waitForFunction(() => document.title === "◌ Chat fixture");
    await until(
      async () => (await findTabs(otherChat.url()))[0]?.title,
      (title) => title === "◌ Chat fixture",
      "Chrome's tab title did not pick up the ChatGPT responding marker",
    );
    await modernSubmit.evaluate((submit) => {
      const hidden = document.createElement("button");
      hidden.hidden = true;
      hidden.dataset.testid = "stop-button";
      submit.before(hidden);
    });
    assert.equal(await otherChat.title(), "◌ Chat fixture");
    await modernSubmit.evaluate((submit) => {
      submit.setAttribute("type", "submit");
      submit.setAttribute("aria-label", "Send");
    });
    await otherChat.waitForFunction(() => document.title === "Chat fixture");
    await modernSubmit.evaluate((submit) => {
      submit.setAttribute("type", "button");
      submit.setAttribute("aria-label", "Stop");
      const old = submit.closest("form");
      old.style.display = "none";
      const replacement = document.createElement("form");
      replacement.dataset.threadFindComposer = "true";
      const next = document.createElement("button");
      next.id = "replacement-submit";
      next.type = "submit";
      next.setAttribute("aria-label", "Send");
      replacement.append(next);
      old.after(replacement);
    });
    assert.equal(await otherChat.title(), "Chat fixture");
    const replacementSubmit = otherChat.locator("#replacement-submit");
    await replacementSubmit.evaluate((submit) => {
      submit.type = "button";
      submit.setAttribute("aria-label", "Stop");
    });
    await otherChat.waitForFunction(() => document.title === "◌ Chat fixture");
    const duringRemount = await replacementSubmit.evaluate(async (submit) => {
      const composer = submit.closest("form");
      const parent = composer.parentElement;
      document.querySelectorAll("form").forEach((form) => form.remove());
      await new Promise((resolve) => setTimeout(resolve, 60));
      const title = document.title;
      parent.append(composer);
      return title;
    });
    assert.equal(duringRemount, "◌ Chat fixture");
    await replacementSubmit.evaluate((submit) => {
      submit.setAttribute("data-composer-voice-start", "true");
      submit.setAttribute("aria-label", "Start voice");
    });
    await otherChat.waitForFunction(() => document.title === "Chat fixture");
    await replacementSubmit.evaluate((submit) => {
      submit.removeAttribute("data-composer-voice-start");
      submit.setAttribute("aria-label", "Stop");
    });
    await otherChat.waitForFunction(() => document.title === "◌ Chat fixture");
    await replacementSubmit.evaluate((submit) =>
      submit.closest("form").remove(),
    );
    await otherChat.waitForFunction(() => document.title === "Chat fixture");
    await options.getByRole("checkbox", activityToggle).click();
    await chat.waitForFunction(
      () => document.title === "New conversation name",
    );
    console.log(
      "PASS ChatGPT indicator for both composer layouts, hidden controls, remounts, background tabs and teardown",
    );

    await until(
      async () => hits.get("/scheduled"),
      (count) => count > initialLoads,
      "The real Chrome alarm did not reload its scheduled tab",
      44_000,
    );
    await routeOptions("Tab Discarder", "tab-refresh-schedules");
    assert.ok(await worker.evaluate((id) => chrome.tabs.get(id), scheduled.id));
    await options
      .getByRole("button", { name: `Stop refreshing ${base}/scheduled` })
      .click();
    await options.getByText("No scheduled tabs.").waitFor();
    assert.equal(
      await worker.evaluate(() => chrome.alarms.get("mods.tabRefresh")),
      undefined,
    );
    console.log(
      "PASS a real Chrome alarm refreshes the selected tab and Stop clears the alarm",
    );
  } finally {
    if (heldCleanup && !heldCleanup.writableEnded) heldCleanup.end();
    await context?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
