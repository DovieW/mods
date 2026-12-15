const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { stopWorker } = require("./browser-worker.cjs");

const api = "http://127.0.0.1:5600/api/0";
const domain = "website-time-test.example";
const enabledKey = "mods.websiteTime.enabled";
const helper = process.env.MODS_WEBSITE_TIME_TEST_HELPER;
const report = process.env.MODS_WEBSITE_TIME_TEST_TRAFFIC;
const testServer = Number(process.env.MODS_WEBSITE_TIME_TEST_SERVER_PID);

async function request(route, body) {
  const response = await fetch(
    api + route,
    body === undefined
      ? undefined
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  if (response.status === 404) return [];
  assert.ok(
    response.ok,
    `ActivityWatch replied ${response.status} to ${route}`,
  );
  const text = await response.text();
  return text ? JSON.parse(text) : undefined;
}

async function until(read, expected) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = await read();
    if (expected(result)) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail("The expected website-time state did not appear.");
}

async function registerHelper(config, profile, extensionOrigin) {
  const manifest = JSON.stringify({
    name: "com.doview.browser_mods",
    description: "Browser Mods helper in the disposable profile",
    path: path.resolve(helper),
    type: "stdio",
    allowed_origins: [extensionOrigin],
  });
  for (const root of [profile, path.join(config, "google-chrome")]) {
    const directory = path.join(root, "NativeMessagingHosts");
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(
      path.join(directory, "com.doview.browser_mods.json"),
      manifest,
    );
  }
}

(async () => {
  if (helper) {
    // Refuse to write fixtures to a running production ActivityWatch profile.
    const { testing } = await request("/info");
    assert.equal(
      testing,
      true,
      "Run the ActivityWatch integration against an isolated testing instance.",
    );
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-website-time-"));
  const config = path.join(root, "config");
  const extension = path.join(root, "extension");
  const server = http.createServer((_req, res) =>
    res.end("<title>Private fixture page title</title>"),
  );
  let browser;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    const manifestPath = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    // Chrome's native permission dialog is outside the headless viewport.
    const grants = ["idle", "nativeMessaging"];
    assert.ok(
      grants.every((grant) => manifest.optional_permissions.includes(grant)),
    );
    assert.ok(grants.every((grant) => !manifest.permissions.includes(grant)));
    manifest.permissions.push(...grants);
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (grant) => !grants.includes(grant),
    );
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    browser = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        viewport: { width: 1200, height: 850 },
        env: { ...process.env, HOME: root, XDG_CONFIG_HOME: config },
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
          `--host-resolver-rules=MAP ${domain} 127.0.0.1`,
          "--no-proxy-server",
        ],
      },
    );
    browser.setDefaultTimeout(8_000);
    const worker =
      browser.serviceWorkers()[0] ??
      (await browser.waitForEvent("serviceworker"));
    const origin = `chrome-extension://${new URL(worker.url()).host}/`;
    const { hostname } = helper ? await request("/info") : {};
    const windowId = `aw-watcher-window_${hostname}`;
    const webId = `aw-watcher-web-chrome_${hostname}`;
    const windowBucket = `/buckets/${windowId}`;
    const bucket = `/buckets/${webId}`;
    if (helper) {
      await registerHelper(config, path.join(root, "profile"), origin);
      const status = () =>
        worker.evaluate(() =>
          chrome.runtime.sendNativeMessage("com.doview.browser_mods", {
            action: "website-time-focus-status",
          }),
        );
      assert.deepEqual(await status(), {
        ok: false,
        code: "desktop_focus_unavailable",
      });
      await request(windowBucket, {
        hostname,
        type: "currentwindow",
        client: "fixture",
      });
      assert.deepEqual(await status(), { ok: true });
    }
    const options = browser.pages()[0] ?? (await browser.newPage());
    await options.goto(origin + "options.html#Website%20time");
    await options
      .getByRole("heading", { name: "Website time", exact: true })
      .waitFor();
    if (process.platform !== "linux") {
      await options
        .getByText("Website time is available on Kubuntu", { exact: false })
        .waitFor();
      return;
    }
    const toggle = options.getByRole("checkbox", {
      name: "Record website time in this Chrome profile",
    });
    assert.equal(await toggle.isChecked(), false);
    const testConnection = options.getByRole("button", {
      name: "Test connection",
    });
    await testConnection.click();
    if (!helper) {
      await options
        .getByRole("alert")
        .filter({
          hasText: "Install or update the Browser Mods desktop helper",
        })
        .waitFor();
      assert.equal(await toggle.isChecked(), false);
      await options.setViewportSize({ width: 390, height: 760 });
      assert.ok(
        await options.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      return;
    }

    await options.getByText("Connected to local ActivityWatch.").waitFor();
    assert.deepEqual(await request(bucket + "/events"), []);
    const desktopEvent = (start, duration, app) => ({
      timestamp: new Date(start).toISOString(),
      duration,
      data: { app, title: "Private desktop title", classname: app },
    });
    const readVisit = () =>
      options.evaluate(async () => {
        const key = "mods.websiteTime.visit";
        return (await chrome.storage.session.get(key))[key];
      });
    await toggle.press("Space");
    await until(() => toggle.isChecked(), Boolean);
    const site = await browser.newPage();
    const url = `http://${domain}:${server.address().port}/private-path?private-query=1#private-fragment`;
    await site.goto(url);
    await site.bringToFront();
    const visit = await until(readVisit, (value) => value?.hostname === domain);
    await site.waitForTimeout(1_250);
    await request(windowBucket + "/events", [
      desktopEvent(
        visit.started,
        (Date.now() - visit.started + 150) / 1000,
        "google-chrome",
      ),
    ]);
    await options.bringToFront();
    const rows = await until(
      () => request(bucket + "/events"),
      (events) => events.some((row) => row.data.url === "https://" + domain),
    );
    const row = rows.find((row) => row.data.url === "https://" + domain);
    assert.deepEqual(row.data, {
      url: "https://" + domain,
      title: domain,
      audible: false,
      incognito: false,
    });
    assert.ok(row.duration >= 1 && row.duration < 5);

    // Model a missed app blur and return with a real Chrome tab boundary and
    // separate desktop evidence. A background navigation must leave it open.
    await site.bringToFront();
    const resumed = await until(
      readVisit,
      (value) => value?.hostname === domain,
    );
    const sampleStart = resumed.started;
    await request(windowBucket + "/events", [
      desktopEvent(sampleStart, 2.05, "google-chrome"),
    ]);
    await options.goto(origin + "options.html#Website%20time");
    assert.equal((await readVisit()).started, sampleStart);
    await site.waitForTimeout(3_000);
    const otherAppStart = sampleStart + 2100;
    const otherAppEnd = Date.now();
    await request(windowBucket + "/events", [
      desktopEvent(
        otherAppStart,
        (otherAppEnd - otherAppStart) / 1000,
        "other-app",
      ),
    ]);
    const stopped = await stopWorker(
      browser,
      options,
      new URL(worker.url()).host,
    );
    let afterSwitch;
    try {
      await options.bringToFront();
      afterSwitch = await until(
        () => request(bucket + "/events"),
        (events) =>
          events.some(
            (event) => event.timestamp === new Date(sampleStart).toISOString(),
          ),
      );
      assert.equal(stopped.restarts(), 1);
    } finally {
      await stopped.close();
    }
    assert.deepEqual(
      afterSwitch
        .filter(
          (event) => event.timestamp === new Date(sampleStart).toISOString(),
        )
        .map((event) => event.duration),
      [2.05],
    );

    const otherTab = await browser.newPage();
    await otherTab.goto(url);
    const rapidStart = await until(
      readVisit,
      (value) => value?.hostname === domain,
    );
    await request(windowBucket + "/events", [
      desktopEvent(rapidStart.started, 1.4, "google-chrome"),
    ]);
    await otherTab.waitForTimeout(150);
    await site.bringToFront();
    const switched = await until(
      readVisit,
      (value) => value?.tabId === resumed.tabId,
    );
    await site.waitForTimeout(150);
    await otherTab.bringToFront();
    const returned = await until(
      readVisit,
      (value) => value?.tabId === rapidStart.tabId,
    );
    await otherTab.waitForTimeout(150);
    await options.bringToFront();
    const expectedRapid = [rapidStart, switched, returned].map((entry) =>
      new Date(entry.started).toISOString(),
    );
    afterSwitch = await until(
      () => request(bucket + "/events"),
      (events) =>
        expectedRapid.every((timestamp) =>
          events.some((event) => event.timestamp === timestamp),
        ),
    );
    for (const timestamp of expectedRapid)
      assert.equal(
        afterSwitch.filter((event) => event.timestamp === timestamp).length,
        1,
      );
    await otherTab.close();

    if (testServer) {
      assert.ok(
        (await fs.readFile(`/proc/${testServer}/cmdline`, "utf8"))
          .split("\0")
          .includes("--testing"),
        "Only the isolated ActivityWatch server can be stopped.",
      );
      await site.bringToFront();
      const interrupted = await until(
        readVisit,
        (value) => value?.hostname === domain,
      );
      process.kill(testServer, "SIGSTOP");
      try {
        await options.bringToFront();
        await options
          .getByText("Start ActivityWatch on this computer and try again.")
          .waitFor();
      } finally {
        process.kill(testServer, "SIGCONT");
      }
      await site.bringToFront();
      const recovered = await until(
        readVisit,
        (value) => value?.hostname === domain,
      );
      await site.waitForTimeout(250);
      await request(windowBucket + "/events", [
        desktopEvent(
          recovered.started,
          (Date.now() - recovered.started + 100) / 1000,
          "google-chrome",
        ),
      ]);
      await options.bringToFront();
      const finalRows = await until(
        () => request(bucket + "/events"),
        (events) => events.length > afterSwitch.length,
      );
      assert.equal(finalRows.length, afterSwitch.length + 1);
      assert.ok(
        !finalRows.some(
          (event) =>
            event.timestamp === new Date(interrupted.started).toISOString(),
        ),
      );
      assert.equal(
        finalRows.filter(
          (event) =>
            event.timestamp === new Date(recovered.started).toISOString(),
        ).length,
        1,
      );
      await options
        .getByText("Start ActivityWatch on this computer and try again.")
        .waitFor({ state: "hidden" });
      afterSwitch = finalRows;
    }
    await toggle.press("Space");
    await until(
      () => toggle.isChecked(),
      (checked) => !checked,
    );
    assert.deepEqual(
      await options.evaluate(
        async (key) => chrome.storage.sync.get(key),
        enabledKey,
      ),
      {},
    );

    const afk = `/buckets/aw-watcher-afk_${hostname}`;
    await request(afk, { hostname, type: "afkstatus", client: "fixture" });
    await request(afk + "/events", [
      {
        timestamp: row.timestamp,
        duration: 20,
        data: { status: "not-afk" },
      },
    ]);

    const dashboard = await browser.newPage();
    await dashboard.goto("http://127.0.0.1:5600/");
    await dashboard
      .getByRole("link", { name: "Activity", exact: true })
      .click();
    await dashboard.getByText("Browser", { exact: true }).first().click();
    const showDomain = dashboard
      .getByText(domain, { exact: false })
      .filter({ visible: true });
    await showDomain.first().waitFor();
    const rawDuration = afterSwitch.reduce(
      (sum, event) => sum + event.duration,
      0,
    );
    const ordered = afterSwitch.toSorted(
      (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
    );
    for (let index = 1; index < ordered.length; index++) {
      const before = ordered[index - 1];
      assert.ok(
        Date.parse(before.timestamp) + before.duration * 1000 <=
          Date.parse(ordered[index].timestamp),
      );
    }
    const [dashboardRows] = await request("/query/", {
      timeperiods: [`${row.timestamp}/${new Date().toISOString()}`],
      query: [
        `windows = flood(query_bucket("${windowId}"));`,
        'chrome = filter_keyvals(windows, "app", ["google-chrome"]);',
        `web = flood(query_bucket("${webId}"));`,
        `afk = flood(query_bucket("${afk.slice("/buckets/".length)}"));`,
        'active = filter_keyvals(afk, "status", ["not-afk"]);',
        "browser = filter_period_intersect(web, chrome);",
        "RETURN = filter_period_intersect(browser, active);",
      ],
    });
    const dashboardDuration = dashboardRows.reduce(
      (sum, event) => sum + event.duration,
      0,
    );
    for (const event of dashboardRows) {
      const start = Date.parse(event.timestamp);
      const overlap =
        Math.min(start + event.duration * 1000, otherAppEnd) -
        Math.max(start, otherAppStart);
      assert.ok(
        overlap <= 1,
        "Dashboard credited the known non-Chrome interval",
      );
    }
    let dotDuration;
    if (report) {
      const output = JSON.parse(
        execFileSync(report, ["--by", "15min", "--with-activity", "--json"], {
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        }),
      );
      dotDuration = output.rows
        .flatMap((row) => row.foreground_sites ?? [])
        .filter(({ name }) => name === domain)
        .reduce((sum, entry) => sum + entry.active_seconds, 0);
      assert.ok(
        Math.abs(dotDuration - rawDuration) < 0.25,
        `${dotDuration} vs ${rawDuration}`,
      );
    }
    const gallery = process.env.MODS_WEBSITE_TIME_TEST_GALLERY;
    if (gallery) {
      await fs.mkdir(gallery, { recursive: true });
      await dashboard.screenshot({
        path: path.join(gallery, "activitywatch.png"),
      });
      await options.screenshot({ path: path.join(gallery, "options.png") });
      await options.setViewportSize({ width: 390, height: 760 });
      await options.screenshot({
        path: path.join(gallery, "options-narrow.png"),
      });
    }
    console.log(
      `Website time fixture totals in seconds. Raw ${rawDuration.toFixed(3)}, ActivityWatch dashboard query ${dashboardDuration.toFixed(3)}${dotDuration === undefined ? "" : `, dot-traffic ${dotDuration.toFixed(3)}`}.`,
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
