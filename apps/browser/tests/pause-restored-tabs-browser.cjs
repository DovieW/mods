const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");

const setting = "mods.pauseRestoredTabs.v1";
const pausedPrefix = "chrome://newtab/#mods-paused:";
const pausedMarker =
  /^chrome:\/\/newtab\/#mods-paused:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const groupTitle = "Restore fixture";
const timeout = 12_000;
const source = path.resolve(
  process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
);

async function until(read, accept, label) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accept(value)) return value;
    await delay(25);
  }
  throw Error(`${label}: ${JSON.stringify(value)}`);
}

function createFixture() {
  const requests = new Map();
  let slow = false;
  const server = http.createServer((request, response) => {
    const url = request.url;
    if (!url.startsWith("/restore/") && !url.startsWith("/asset/")) {
      response.writeHead(404).end();
      return;
    }
    requests.set(url, (requests.get(url) ?? 0) + 1);
    if (url.startsWith("/asset/")) {
      response
        .writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Type": "application/javascript",
        })
        .end("document.documentElement.dataset.fixtureLoaded = 'true';");
      return;
    }
    const page = new URL(url, "http://fixture.invalid");
    const respond = () => {
      const assets = [1, 2, 3]
        .map(
          (index) => `<script src="/asset/${index}${page.pathname}"></script>`,
        )
        .join("");
      response
        .writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Type": "text/html; charset=utf-8",
        })
        .end(`<title>Restore fixture</title><p>Fixture loaded</p>${assets}`);
    };
    if (!slow) return respond();
    // Give the extension time to cancel the in-flight document before Chrome
    // can discover its subresources. Record the document even if canceled.
    const timer = setTimeout(respond, 800);
    response.on("close", () => clearTimeout(timer));
  });
  const start = () => {
    requests.clear();
    slow = true;
  };
  const stop = () => {
    slow = false;
  };
  const counts = (urls) =>
    Object.fromEntries(
      urls.map((url) => {
        const { pathname, search } = new URL(url);
        return [
          pathname,
          {
            documents: requests.get(pathname + search) ?? 0,
            assets: [1, 2, 3].reduce(
              (total, index) =>
                total + (requests.get(`/asset/${index}${pathname}`) ?? 0),
              0,
            ),
          },
        ];
      }),
    );
  return { server, start, stop, counts };
}

function browserHarness(profile, extension) {
  let context;
  let worker;
  let extensionId;
  const prefsFile = path.join(profile, "Default", "Preferences");
  const isWorker = (candidate) => new URL(candidate.url()).host === extensionId;
  async function launch({ restore = false, useStartupPrefs = false } = {}) {
    const started = Date.now();
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: process.env.SHORTCUTS_HEADED !== "1",
      viewport: null,
      // Playwright's explicit about:blank would otherwise start an extra tab.
      ignoreDefaultArgs: [
        "--disable-extensions",
        ...(restore || useStartupPrefs ? ["about:blank"] : []),
      ],
      args: [
        "--no-proxy-server",
        "--host-resolver-rules=MAP *.test 127.0.0.1",
        ...(!extensionId ? ["--enable-unsafe-extension-debugging"] : []),
        ...(restore ? ["--restore-last-session"] : []),
      ],
    });
    context.setDefaultTimeout(timeout);
    if (!extensionId) {
      const manager = await context.newPage();
      await manager.goto("chrome://extensions/");
      await manager.evaluate(() =>
        chrome.developerPrivate.updateProfileConfiguration({
          inDeveloperMode: true,
        }),
      );
      const cdp = await context.browser().newBrowserCDPSession();
      ({ id: extensionId } = await cdp.send("Extensions.loadUnpacked", {
        path: extension,
      }));
      await cdp.detach();
      await manager.close();
    }
    worker =
      context.serviceWorkers().find(isWorker) ??
      (await context.waitForEvent("serviceworker", isWorker));
    return started;
  }
  const close = async () => {
    await context?.close();
    context = undefined;
  };
  const updateProfile = async (mutate) => {
    assert.equal(context, undefined);
    const prefs = JSON.parse(await fs.readFile(prefsFile, "utf8"));
    mutate(prefs, prefs.extensions.settings[extensionId]);
    await fs.writeFile(prefsFile, JSON.stringify(prefs));
  };
  const evaluate = (fn, arg) => worker.evaluate(fn, arg);
  const reload = async () => {
    const previous = worker;
    const restarted = context.waitForEvent(
      "serviceworker",
      (candidate) => candidate !== previous && isWorker(candidate),
    );
    await previous.evaluate(() => {
      // Return the evaluation result before Chrome unloads this worker.
      setTimeout(() => chrome.runtime.reload(), 100);
    });
    worker = await restarted;
  };
  const options = async (route) => {
    const page = await context.newPage();
    await page.goto(
      `chrome-extension://${extensionId}/options.html#${encodeURIComponent(route)}`,
    );
    await page.getByRole("heading", { name: route, exact: true }).waitFor();
    return page;
  };
  const tabs = (windowId) =>
    evaluate(
      (windowId) => chrome.tabs.query({ windowId, windowType: "normal" }),
      windowId,
    );
  const pageAt = (url) => {
    const documentUrl = url.startsWith(pausedPrefix)
      ? `chrome-extension://${extensionId}/newtab.html${new URL(url).hash}`
      : url;
    return until(
      () => context.pages().find((page) => page.url() === documentUrl),
      Boolean,
      `No page at ${url}`,
    );
  };
  return {
    launch,
    close,
    evaluate,
    reload,
    options,
    tabs,
    pageAt,
    updateProfile,
    version: () => context.browser().version(),
  };
}

function seedSessionsGrant(_prefs, installed) {
  // Headless Chrome cannot accept the browser's permission prompt. Seed the
  // disposable profile with its accepted permission and keep the build intact.
  for (const key of ["granted_permissions", "active_permissions"]) {
    assert.ok(!installed[key].api.includes("sessions"));
    installed[key].api.push("sessions");
  }
}

function retainUnpackedInstall(_prefs, installed) {
  // Chrome normally removes CDP installs on restart. Preserve the same
  // unpacked build as a developer-mode Load unpacked install.
  const installedViaCdp = 1 << 15;
  assert.ok(installed.creation_flags & installedViaCdp);
  installed.creation_flags &= ~installedViaCdp;
}

const layout = (tabs) =>
  tabs.map(({ index, pinned, active, groupId }) => ({
    index,
    pinned,
    active,
    grouped: groupId >= 0,
  }));

async function fixtureWindow(browser, urls, reuseInitial) {
  const tabs = await browser.evaluate(
    async ({ urls, reuseInitial, groupTitle }) => {
      const windows = await chrome.windows.getAll({
        windowTypes: ["normal"],
        populate: true,
      });
      const window = reuseInitial
        ? windows[0]
        : await chrome.windows.create({ url: "about:blank" });
      const windowId = window.id;
      const [first] = window.tabs;
      await chrome.tabs.update(first.id, { url: urls[0], pinned: true });
      const created = [first.id];
      for (const url of urls.slice(1)) {
        const tab = await chrome.tabs.create({ windowId, url, active: false });
        created.push(tab.id);
      }
      const groupId = await chrome.tabs.group({ tabIds: created.slice(1, 3) });
      await chrome.tabGroups.update(groupId, {
        title: groupTitle,
        color: "blue",
      });
      await chrome.tabs.update(created[2], { active: true });
      return { windowId, created };
    },
    { urls, reuseInitial, groupTitle },
  );
  return until(
    () => browser.tabs(tabs.windowId),
    (list) =>
      list.length === urls.length &&
      list.every(
        (tab, index) =>
          tab.url === urls[index] &&
          tab.status === "complete" &&
          !tab.pendingUrl &&
          !tab.discarded,
      ),
    "Fixture tabs did not finish loading",
  );
}

async function createExemptions(browser, rules) {
  const options = await browser.options("URL rules");
  const add = options.getByRole("button", { name: "Add restore exemption" });
  for (const { type, address } of rules) {
    await add.click();
    await options
      .getByRole("combobox", { name: "URL rule match type" })
      .click();
    await options.getByRole("option", { name: type, exact: true }).click();
    await options
      .getByLabel(type === "Domain" ? "Matching domain" : "Matching URL")
      .fill(address);
    await options
      .getByRole("button", { name: "Save URL rule", exact: true })
      .click();
    await options.getByText("URL rule saved.", { exact: true }).waitFor();
  }
  assert.equal(
    await options
      .getByText("Load immediately on restore", { exact: true })
      .count(),
    rules.length,
  );
  const restoreRows = options.getByRole("listitem").filter({
    hasText: "Load immediately on restore",
  });
  assert.equal(
    await restoreRows
      .getByRole("button", { name: "Allow site access" })
      .count(),
    0,
  );
  assert.deepEqual(
    await options.evaluate(
      async () => (await chrome.permissions.getAll()).origins,
    ),
    [],
  );
  await options.close();
}

async function assertGroup(browser, groupId) {
  const group = await browser.evaluate(
    (id) => chrome.tabGroups.get(id),
    groupId,
  );
  assert.equal(group.title, groupTitle);
  assert.equal(group.color, "blue");
}

async function assertRestored(
  browser,
  expected,
  before,
  windowId,
  selected = before.findIndex((tab) => tab.active),
) {
  const tabs = await until(
    () => browser.tabs(windowId),
    (list) =>
      list.length === expected.length &&
      list.every((tab, index) => {
        const address = expected[index];
        if (address === null && !pausedMarker.test(tab.url)) return false;
        if (address !== null && tab.url !== address) return false;
        return (
          !tab.url.startsWith(pausedPrefix) ||
          (tab.status === "complete" && !tab.pendingUrl)
        );
      }),
    "Native session did not restore to the expected addresses",
  );
  assert.deepEqual(
    layout(tabs),
    layout(before).map((tab, index) => ({
      ...tab,
      active: index === selected,
    })),
  );
  assert.equal(tabs[1].groupId, tabs[2].groupId);
  await assertGroup(browser, tabs[2].groupId);
  return tabs;
}

async function assertPausedPage(browser, tab, original) {
  const page = await browser.pageAt(tab.url);
  const { host, pathname } = new URL(original);
  await page
    .getByRole("heading", { name: "Page paused", exact: true })
    .waitFor();
  await page.getByText(host + pathname, { exact: true }).waitFor();
  await page.getByRole("button", { name: "Load page", exact: true }).waitFor();
  return page;
}

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-pause-restored-"));
  const extension = path.join(root, "extension");
  const profile = path.join(root, "profile");
  const browser = browserHarness(profile, extension);
  const { server, start, stop, counts } = createFixture();
  try {
    await fs.cp(source, extension, { recursive: true });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const base = `http://fixture.test:${port}`;
    const exemptHost = `http://immediate.test:${port}`;
    const urls = [
      `${base}/restore/pinned`,
      `${base}/restore/grouped`,
      `${base}/restore/selected?x=1&y=two#full-fragment`,
      `${base}/restore/exact`,
      `${base}/restore/prefix/child`,
      `${exemptHost}/restore/domain`,
    ];
    const selected = urls[2];

    await browser.launch();
    console.log(`Chromium ${browser.version()} native session restore`);
    const options = await browser.options("Performance");
    assert.equal(
      await options
        .getByRole("checkbox", { name: "Pause restored tabs" })
        .isChecked(),
      false,
    );
    await options.close();
    const initial = await fixtureWindow(browser, urls, true);
    await browser.close();
    await browser.updateProfile(retainUnpackedInstall);

    start();
    const nativeStarted = await browser.launch({ restore: true });
    const native = await assertRestored(browser, urls, initial);
    const nativePage = await browser.pageAt(selected);
    await nativePage.getByText("Fixture loaded", { exact: true }).waitFor();
    await nativePage.waitForFunction(
      () =>
        document.documentElement.dataset.fixtureLoaded === "true" &&
        document.readyState === "complete",
    );
    const nativeMs = Date.now() - nativeStarted;
    const nativeCounts = counts(urls);
    assert.equal(nativeCounts["/restore/selected"].assets, 3);
    stop();

    await createExemptions(browser, [
      { type: "Exact URL", address: urls[3] },
      { type: "URL prefix", address: `${base}/restore/prefix/` },
      { type: "Domain", address: "immediate.test" },
    ]);
    const performance = await browser.options("Performance");
    await performance
      .getByRole("checkbox", { name: "Pause restored tabs" })
      .click();
    await performance
      .getByRole("button", { name: "Allow recently closed window access" })
      .waitFor();
    await performance.waitForFunction(
      async (setting) =>
        (await chrome.storage.local.get(setting))[setting] === true,
      setting,
    );
    await performance.close();
    await browser.evaluate(
      (id) => chrome.tabs.update(id, { active: true }),
      native[2].id,
    );
    const expected = urls.map((url, index) => (index < 3 ? null : url));
    await browser.close();

    start();
    const pausedStarted = await browser.launch({ restore: true });
    const paused = await assertRestored(browser, expected, initial);
    const pausedPage = await assertPausedPage(browser, paused[2], selected);
    const pausedMs = Date.now() - pausedStarted;
    const pausedCounts = counts(urls);
    for (const url of urls.slice(0, 3)) {
      assert.equal(pausedCounts[new URL(url).pathname].assets, 0);
    }
    console.log(
      `PASS startup pauses the selected tab, preserves layout, and honors all three exemption scopes ${JSON.stringify({ nativeMs, pausedMs, nativeCounts, pausedCounts })}`,
    );
    assert.equal(new Set(paused.slice(0, 3).map((tab) => tab.url)).size, 3);
    await assertPausedPage(browser, paused[0], urls[0]);
    await assertPausedPage(browser, paused[1], urls[1]);
    assert.equal(
      await browser.evaluate(() =>
        chrome.permissions.contains({ permissions: ["sessions"] }),
      ),
      false,
    );
    if (process.env.SHORTCUTS_TEST_ARTIFACTS) {
      const artifacts = process.env.SHORTCUTS_TEST_ARTIFACTS;
      await fs.mkdir(artifacts, { recursive: true });
      await pausedPage.screenshot({
        path: path.join(artifacts, "page-paused.png"),
      });
      await pausedPage.setViewportSize({ width: 390, height: 700 });
      await pausedPage.screenshot({
        path: path.join(artifacts, "page-paused-narrow.png"),
      });
    }
    for (let index = 3; index < urls.length; index++) {
      await browser.evaluate(
        (id) => chrome.tabs.update(id, { active: true }),
        paused[index].id,
      );
      const exempt = await browser.pageAt(urls[index]);
      await exempt.getByText("Fixture loaded", { exact: true }).waitFor();
    }
    await browser.evaluate(
      (id) => chrome.tabs.update(id, { active: true }),
      paused[2].id,
    );
    stop();

    await browser.close();
    await browser.updateProfile(seedSessionsGrant);
    await browser.launch({ restore: true });
    const pausedAddresses = paused.map((tab) => tab.url);
    const persisted = await assertRestored(browser, pausedAddresses, initial);
    console.log("PASS paused URLs and layout survive another browser restart");

    // A deliberately reopened New Tab shares Chrome's update fallback URL.
    // The update must recover only the tabs that were still paused.
    await browser.evaluate(
      (id) => chrome.tabs.update(id, { url: "chrome://newtab/" }),
      persisted[1].id,
    );
    const afterNavigation = pausedAddresses.slice();
    afterNavigation[1] = "chrome://newtab/";
    await assertRestored(browser, afterNavigation, persisted);

    const manifestFile = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
    manifest.version = manifest.version
      .split(".")
      .map((part, index) => (index === 2 ? String(Number(part) + 1) : part))
      .join(".");
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
    await browser.reload();
    assert.equal(
      await browser.evaluate(() => chrome.runtime.getManifest().version),
      manifest.version,
    );
    const updated = await assertRestored(browser, afterNavigation, persisted);
    assert.deepEqual(
      updated.map(({ id, groupId }) => [id, groupId]),
      persisted.map(({ id, groupId }) => [id, groupId]),
    );
    const updatedPage = await assertPausedPage(browser, updated[2], selected);
    await updatedPage
      .getByRole("button", { name: "Load page", exact: true })
      .click();
    await updatedPage.waitForURL(selected);
    await updatedPage.getByText("Fixture loaded", { exact: true }).waitFor();
    const resumed = await browser.evaluate(
      (id) => chrome.tabs.get(id),
      updated[2].id,
    );
    assert.equal(resumed.index, persisted[2].index);
    assert.equal(resumed.groupId, persisted[2].groupId);
    assert.equal(resumed.url, selected);
    console.log(
      "PASS a live extension version update preserves paused tab IDs, layout, and URLs, then Load page resumes in place",
    );

    const secondary = urls.map((url) =>
      url.replace("/restore/", "/restore/window-"),
    );
    // Keep the same exemption scopes applicable to the three exempt addresses.
    secondary.splice(3, 3, ...urls.slice(3));
    const prior = await fixtureWindow(browser, secondary, false);
    const session = await browser.evaluate(async (id) => {
      await chrome.windows.remove(id);
      const [recent] = await chrome.sessions.getRecentlyClosed({
        maxResults: 1,
      });
      return recent.window;
    }, prior[0].windowId);
    assert.deepEqual(
      session.tabs.map((tab) => tab.url),
      secondary,
    );

    const ordinary = await fixtureWindow(browser, secondary, false);
    assert.deepEqual(
      ordinary.map((tab) => tab.url),
      secondary,
    );
    const ordinaryPage = await browser.pageAt(secondary[2]);
    await ordinaryPage.goto(`${base}/restore/ordinary-navigation`);
    await ordinaryPage.getByText("Fixture loaded", { exact: true }).waitFor();
    const reopenedExpected = secondary.map((url, index) =>
      index < 3 ? null : url,
    );
    start();
    const windowStarted = Date.now();
    const restoredWindow = await browser.evaluate(
      async (sessionId) => (await chrome.sessions.restore(sessionId)).window,
      session.sessionId,
    );
    // Chrome may select a different tab for a recently closed window than
    // the one selected before it was closed.
    const reopenedSelected = restoredWindow.tabs.findIndex((tab) => tab.active);
    assert.ok(reopenedSelected >= 0);
    const reopened = await assertRestored(
      browser,
      reopenedExpected,
      prior,
      restoredWindow.id,
      reopenedSelected,
    );
    const navigated = await browser.evaluate(
      (id) => chrome.tabs.get(id),
      ordinary[2].id,
    );
    assert.equal(navigated.url, `${base}/restore/ordinary-navigation`);
    const reopenedMs = Date.now() - windowStarted;
    const reopenedCounts = counts(secondary);
    for (const url of secondary.slice(0, 3)) {
      assert.equal(reopenedCounts[new URL(url).pathname].assets, 0);
    }
    console.log(
      `PASS Chrome reopens the recently closed window in place and ordinary tab creation and navigation still load ${JSON.stringify({ reopenedMs, reopenedCounts })}`,
    );

    stop();
    const restoredPausedWindow = await browser.evaluate(async (windowId) => {
      await chrome.windows.remove(windowId);
      const [recent] = await chrome.sessions.getRecentlyClosed({
        maxResults: 1,
      });
      return (await chrome.sessions.restore(recent.window.sessionId)).window;
    }, restoredWindow.id);
    const reopenedAgain = await assertRestored(
      browser,
      reopened.map((tab) => tab.url),
      reopened,
      restoredPausedWindow.id,
      restoredPausedWindow.tabs.findIndex((tab) => tab.active),
    );
    await assertPausedPage(browser, reopenedAgain[2], secondary[2]);
    console.log(
      "PASS a previously paused window retains its recoverable destination when closed and reopened",
    );

    const singleAddress = `${base}/restore/individual-tab`;
    const single = await browser.evaluate(
      (url) => chrome.tabs.create({ url }),
      singleAddress,
    );
    const singlePage = await browser.pageAt(singleAddress);
    await singlePage.getByText("Fixture loaded", { exact: true }).waitFor();
    await browser.evaluate(async (id) => {
      await chrome.tabs.remove(id);
      const [recent] = await chrome.sessions.getRecentlyClosed({
        maxResults: 1,
      });
      await chrome.sessions.restore(recent.tab.sessionId);
    }, single.id);
    const reopenedSingle = await browser.pageAt(singleAddress);
    await reopenedSingle.getByText("Fixture loaded", { exact: true }).waitFor();
    console.log("PASS Chrome reopens individual tabs normally");

    await browser.close();
    const startupAddress = `${base}/restore/ordinary-startup`;
    await browser.updateProfile((prefs) => {
      // Chrome's "Open a specific page or set of pages" startup setting.
      prefs.session = {
        ...prefs.session,
        restore_on_startup: 4,
        startup_urls: [startupAddress],
      };
    });
    await browser.launch({ useStartupPrefs: true });
    const startupPage = await browser.pageAt(startupAddress);
    await startupPage.getByText("Fixture loaded", { exact: true }).waitFor();
    assert.equal(startupPage.url(), startupAddress);
    console.log(
      "PASS Chrome's configured startup page opens normally with pause enabled",
    );
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
