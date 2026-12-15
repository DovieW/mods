const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { chromium } = require("playwright");
const { stopWorker } = require("./browser-worker.cjs");

const extension = path.resolve(
  process.env.MODS_MIXED_EXTENSION || ".output/chrome-mv3",
);
const reportFile = process.env.MODS_MIXED_REPORT;
const sourceGrant = "*://127.0.0.1/*";
const chatGrant = "https://chatgpt.com/*";
const destGrants = [
  "*://localhost/*",
  "http://localhost/*",
  "http://*.localhost/*",
  "https://*.localhost/*",
];
const grants = [sourceGrant, "http://127.0.0.1/*", chatGrant, ...destGrants];
const highlight = "dovies-browser-mods-selection";
const startBrowser = (profile) =>
  chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    ignoreDefaultArgs: ["--disable-back-forward-cache"],
    args: [
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  });

async function seedOptionalHostGrants(profile) {
  const initial = await startBrowser(profile);
  let id;
  try {
    const worker =
      initial.serviceWorkers()[0] ||
      (await initial.waitForEvent("serviceworker"));
    id = new URL(worker.url()).host;
    assert.equal(
      await worker.evaluate(
        async () => (await chrome.permissions.getAll()).origins?.length ?? 0,
      ),
      0,
    );
  } finally {
    await initial.close();
  }
  // The disposable profile starts with the grants a user would approve in
  // Chrome's native dialog. The packaged extension and its manifest stay intact.
  const file = path.join(profile, "Default", "Preferences");
  const prefs = JSON.parse(await fs.readFile(file, "utf8"));
  const installed = prefs.extensions.settings[id];
  for (const key of ["granted_permissions", "active_permissions"]) {
    assert.deepEqual(installed[key].explicit_host ?? [], []);
    installed[key].explicit_host = grants;
  }
  installed.runtime_granted_permissions = {
    api: [],
    explicit_host: grants,
    manifest_permissions: [],
    scriptable_host: [],
  };
  await fs.writeFile(file, JSON.stringify(prefs));
  return id;
}

async function select(page, name, option) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

function selectText(frame) {
  return frame.evaluate(async () => {
    const start = performance.now();
    const range = new Range();
    range.selectNodeContents(document.querySelector("#term"));
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    return { text: selection.toString(), ms: performance.now() - start };
  });
}

function stats(samples) {
  const sorted = samples.toSorted((left, right) => left - right);
  const percentile = (fraction) =>
    Number(sorted[Math.ceil(fraction * sorted.length) - 1].toFixed(2));
  return {
    samples: sorted.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
  };
}

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mods-mixed-"));
  const hits = new Map();
  const server = http.createServer((request, response) => {
    const { url } = request;
    hits.set(url, (hits.get(url) ?? 0) + 1);
    response.setHeader(
      "Cache-Control",
      url === "/history" || url === "/away" ? "max-age=0" : "no-store",
    );
    if (url === "/external.js") {
      response.setHeader("Content-Type", "application/javascript");
      return response.end(
        "document.documentElement.dataset.fixtureScript = 'ran';",
      );
    }
    const port = server.address().port;
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<title>Mixed workflow</title>
      <p id="term">alpha</p><p>alpha and beta</p>
      ${url === "/open" ? `<a href="http://localhost:${port}/start" target="_blank">Visit destination</a>` : ""}
      ${
        url.startsWith("/clean") || url === "/start"
          ? `<iframe src="http://127.0.0.1:${port}/frame" title="Other origin"></iframe>
           <script src="http://127.0.0.1:${port}/external.js"></script>`
          : ""
      }`);
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + server.address().port;
    const destination = "http://localhost:" + server.address().port;
    const target = destination + "/start";
    const result = destination + "/clean?keep=1";
    const id = await seedOptionalHostGrants(profile);
    context = await startBrowser(profile);
    context.setDefaultTimeout(8_000);
    const options = context.pages()[0];
    const tab = await context.newPage();
    const route = async (page) => {
      await options.bringToFront();
      await options.goto(
        "chrome-extension://" +
          id +
          "/options.html#" +
          encodeURIComponent(page),
      );
    };
    const access = (pattern) =>
      options.evaluate(
        (origin) => chrome.permissions.contains({ origins: [origin] }),
        pattern,
      );
    const urlRuleSaved = async () => {
      await options
        .getByText("URL rule saved.")
        .waitFor()
        .catch(async (error) => {
          console.error(
            await options.locator("main").innerText(),
            await options
              .locator("main input")
              .evaluateAll((list) =>
                list.map((e) => [e.name, e.value, e.validationMessage]),
              ),
          );
          throw error;
        });
    };
    await route("URL rules");
    assert.deepEqual(
      await Promise.all(grants.map(access)),
      grants.map(() => true),
    );
    await options.getByRole("button", { name: "Add query cleanup" }).click();
    await select(options, "URL rule match type", "URL prefix");
    await options.getByLabel("Matching URL").fill(destination + "/clean");
    await options.getByLabel("Parameter names to remove").fill("utm_source");
    await options.getByRole("button", { name: "Save URL rule" }).click();
    await urlRuleSaved();
    await options.getByRole("button", { name: "Add redirect" }).click();
    await select(options, "URL rule match type", "Exact URL");
    await options.getByLabel("Matching URL").fill(target);
    await options
      .getByLabel("Destination URL")
      .fill(result + "&utm_source=fixture");
    await options.getByRole("button", { name: "Save URL rule" }).click();
    await urlRuleSaved();

    async function background(enabled) {
      await route("Link opening rules");
      const remove = options.getByRole("button", {
        name: "Remove override for 127.0.0.1",
      });
      if (enabled) {
        await options.getByLabel("Source site hostname").fill("127.0.0.1");
        await options
          .getByRole("button", { name: "Save site override" })
          .click();
        await remove.waitFor();
      } else {
        await remove.click();
        await remove.waitFor({ state: "hidden" });
      }
    }
    async function highlighting(enabled) {
      await route("Selection highlighting");
      const toggle = options.getByRole("checkbox", {
        name: "Enable selection highlighting",
      });
      await toggle.setChecked(enabled);
      if (enabled) {
        await options
          .getByLabel("Sites to highlight on")
          .fill("localhost, 127.0.0.1");
        await options.getByLabel("Sites to skip").fill("127.0.0.1");
      }
      await options
        .getByRole("button", { name: "Save highlighting settings" })
        .click();
      await options
        .getByText(
          enabled
            ? /Selection highlighting applies/
            : "Selection highlighting disabled.",
        )
        .waitFor();
    }
    const tabs = (url) =>
      options.evaluate((url) => chrome.tabs.query({ url }), url);

    async function visit(routed, useHighlight) {
      await tab.goto(origin + "/open");
      await tab.bringToFront();
      const start = performance.now();
      const opening = context.waitForEvent("page");
      await tab.getByRole("link", { name: "Visit destination" }).click();
      const opened = await opening;
      const address = routed ? result : target;
      await opened.waitForURL(address);
      await opened.waitForLoadState("load");
      const navigation = performance.now() - start;
      assert.equal((await tabs(address))[0].active, !routed);
      await opened.bringToFront();
      const selection = await selectText(opened);
      assert.equal(selection.text, "alpha");
      if (useHighlight) {
        await opened.waitForFunction(
          (key) => CSS.highlights.get(key)?.size === 2,
          highlight,
        );
      } else {
        assert.equal(
          await opened.evaluate((key) => CSS.highlights.has(key), highlight),
          false,
        );
      }
      return { opened, navigation, selection: selection.ms };
    }

    await background(true);
    await highlighting(true);
    if (reportFile) {
      const samples = {
        enabled: { navigation: [], selection: [], idleWakeups: 0 },
        disabled: { navigation: [], selection: [], idleWakeups: 0 },
      };
      let wasEnabled = true;
      for (const mode of ["enabled", "disabled", "disabled", "enabled"]) {
        const on = mode === "enabled";
        if (on !== wasEnabled) {
          await route("URL rules");
          for (const source of [target, destination + "/clean"]) {
            await options
              .getByRole("button", {
                name: (on ? "Enable " : "Disable ") + source,
                exact: true,
              })
              .click();
            await options
              .getByRole("button", {
                name: (on ? "Disable " : "Enable ") + source,
                exact: true,
              })
              .waitFor();
          }
          await background(on);
          await highlighting(on);
          wasEnabled = on;
        }
        for (let sample = 0; sample < 6; sample++) {
          const { opened, navigation, selection } = await visit(on, on);
          samples[mode].navigation.push(navigation);
          samples[mode].selection.push(selection);
          await opened.close();
        }
        const worker = await stopWorker(context, tab, id);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        samples[mode].idleWakeups += worker.restarts();
        await worker.close();
      }
      const report = Object.fromEntries(
        Object.entries(samples).map(([mode, data]) => [
          mode,
          {
            navigationMs: stats(data.navigation),
            selectionTwoFramesMs: stats(data.selection),
            idleMs: 3000,
            workerWakeups: data.idleWakeups,
          },
        ]),
      );
      await fs.writeFile(reportFile, JSON.stringify(report, null, 2) + "\n");
      console.log(JSON.stringify(report));
      return;
    }

    const { opened } = await visit(true, true);
    assert.equal(hits.has("/start"), false);
    assert.equal(hits.has("/clean?keep=1&utm_source=fixture"), false);
    const frame = opened
      .frames()
      .find((item) => item.url() === origin + "/frame");
    assert.ok(frame);
    await selectText(frame);
    assert.equal(
      await frame.evaluate((key) => CSS.highlights.has(key), highlight),
      false,
    );
    assert.equal(
      await opened.locator("html").getAttribute("data-fixture-script"),
      "ran",
    );
    await route("Page rules");
    async function addPageRule(name, action, scope, value, resource) {
      await options
        .getByRole("button", { name: "Add rule", exact: true })
        .click();
      await options.getByLabel("Rule name").fill(name);
      await select(options, "Rule action", action);
      if (!resource) await select(options, "Page rule match type", scope);
      await options
        .getByLabel(resource ? "Matching domain" : "Matching page URL")
        .fill(value);
      if (resource)
        await options
          .getByLabel("Resource URL", { exact: true })
          .fill(resource);
      await options
        .getByRole("button", { name: "Save rule", exact: true })
        .click();
      await options.getByText("Page rule saved.").waitFor();
    }
    const scriptAddress = origin + "/external.js";
    await addPageRule(
      "Cross-origin fixture",
      "Block an external script",
      "Domain",
      "localhost",
      scriptAddress,
    );

    async function explain(gesture, script) {
      await route("Rules|test-url");
      const form = options.getByRole("form", { name: "Test a URL" });
      await form.getByLabel("Destination URL").fill(target);
      if (gesture) {
        await select(options, "How you open it", gesture);
        await form.getByLabel("Source page URL").fill(origin + "/open");
      }
      if (script)
        await form
          .getByLabel("Script URL on the destination page (optional)")
          .fill(script);
      await form.getByRole("button", { name: "Test URL", exact: true }).click();
      const outcome = options.getByRole("region", { name: "URL test result" });
      await outcome.waitFor().catch(async (error) => {
        console.error(await options.locator("main").innerText());
        throw error;
      });
      return outcome;
    }

    let outcome = await explain(
      "Click a link that opens a new tab",
      scriptAddress,
    );
    await outcome
      .getByText("New tab in the background", { exact: true })
      .waitFor();
    await outcome.getByText(result, { exact: true }).waitFor();
    await outcome
      .getByText("Remove query parameters", { exact: true })
      .waitFor();
    await outcome.getByText("Cross-origin fixture", { exact: false }).waitFor();
    await outcome
      .getByText("Applies on the next page load.", { exact: true })
      .waitFor();
    const shots = process.env.MODS_SWEEP_SCREENSHOTS;
    if (shots) {
      await options.screenshot({
        path: path.join(shots, "rules.png"),
        fullPage: true,
      });
      const desktop = options.viewportSize();
      await options.setViewportSize({ width: 390, height: 720 });
      assert.ok(
        await options.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await options.screenshot({
        path: path.join(shots, "rules-narrow.png"),
        fullPage: true,
      });
      await options.setViewportSize(desktop);
    }
    const scriptLoads = hits.get("/external.js");
    await opened.reload();
    assert.equal(hits.get("/external.js"), scriptLoads);
    assert.equal(
      await opened.locator("html").getAttribute("data-fixture-script"),
      null,
    );
    await selectText(opened);
    await opened.waitForFunction((key) => CSS.highlights.has(key), highlight);

    await route("Link opening rules");
    await options
      .getByRole("button", { name: "Add rule", exact: true })
      .click();
    await options.getByLabel("Destination domain").fill("localhost");
    await options.getByLabel("Clicked from").fill("127.0.0.1");
    await select(options, "Open in", "New tab and switch to it");
    await options
      .getByRole("button", { name: "Save rule", exact: true })
      .click();
    const linkRules = options.locator("#link-opening-rules");
    const removeExplicit = linkRules.getByRole("button", {
      name: "Remove rule for localhost",
      exact: true,
    });
    await removeExplicit.waitFor();
    outcome = await explain("Use a modifier or middle click");
    await outcome
      .getByText("Chrome handles the modifier or middle click.")
      .waitFor();
    await tab.goto(origin + "/open");
    await tab.bringToFront();
    const ctrl = context.waitForEvent("page");
    await tab
      .getByRole("link", { name: "Visit destination" })
      .click({ modifiers: ["Control"] });
    const modified = await ctrl;
    await modified.waitForURL(result);
    assert.ok((await tabs(result)).every(({ active }) => !active));
    assert.equal((await tabs(origin + "/open"))[0].active, true);
    await modified.close();
    await route("Link opening rules");
    await removeExplicit.click();
    await removeExplicit.waitFor({ state: "hidden" });

    await route("Page rules");
    await addPageRule(
      "Block the original URL",
      "Block site",
      "Exact URL",
      target,
    );
    outcome = await explain();
    await outcome.getByText("Blocked by Block the original URL.").waitFor();
    assert.equal(
      await outcome.getByText("Redirect", { exact: true }).count(),
      0,
    );
    const blocked = await context.newPage();
    await blocked.goto(target);
    await blocked.waitForURL(/\/blocked\.html\?rule=/);
    assert.equal(hits.has("/start"), false);
    await blocked.close();

    const cached = await context.newPage();
    await cached.goto(destination + "/history");
    await cached.evaluate(() => {
      window.addEventListener("pageshow", ({ persisted }) => {
        document.documentElement.dataset.bfcache = String(persisted);
      });
    });
    await selectText(cached);
    await cached.waitForFunction((key) => CSS.highlights.has(key), highlight);
    await cached.goto(destination + "/away");
    await cached.goBack({ waitUntil: "commit" });
    await cached
      .waitForFunction(
        () => document.documentElement.dataset.bfcache === "true",
      )
      .catch(async (error) => {
        console.error(
          await cached.evaluate(() =>
            performance
              .getEntriesByType("navigation")[0]
              ?.notRestoredReasons?.toJSON(),
          ),
        );
        throw error;
      });
    await selectText(cached);
    await cached.waitForFunction((key) => CSS.highlights.has(key), highlight);
    await cached.goto(destination + "/away");

    await route("ChatGPT tabs");
    const activity = options.getByRole("checkbox", {
      name: "Show when ChatGPT is responding",
    });
    await activity.click();
    await options
      .getByRole("checkbox", {
        name: "Show when ChatGPT is responding",
        checked: true,
      })
      .waitFor();
    await route("Screenshots");
    await options
      .getByRole("button", { name: "Enable ChatGPT tab attachment" })
      .click();
    await options
      .getByRole("button", { name: "Turn off ChatGPT tab attachment" })
      .waitFor();
    await route("Site access");
    const revoke = (origin) =>
      options.getByRole("button", {
        name: "Revoke access for " + origin,
        exact: true,
      });
    const shared = options
      .getByRole("listitem")
      .filter({ has: revoke(chatGrant) });
    await shared
      .getByText(/ChatGPT Activity.*ChatGPT screenshot attachment/)
      .waitFor();
    if (shots)
      await options.screenshot({
        path: path.join(shots, "site-access.png"),
        fullPage: true,
      });
    await revoke(chatGrant).click();
    await options
      .getByRole("status")
      .filter({
        hasText:
          /Affected features include ChatGPT Activity, ChatGPT screenshot attachment/,
      })
      .waitFor();
    assert.equal(await access(chatGrant), false);

    for (const origin of destGrants) {
      if (!(await revoke(origin).count())) continue;
      await revoke(origin).click();
      await revoke(origin).waitFor({ state: "hidden" });
    }
    await opened.waitForFunction((key) => !CSS.highlights.has(key), highlight);
    assert.equal(await access(destGrants[0]), false);
    assert.equal(await access(sourceGrant), true);
    await cached.goBack({ waitUntil: "commit" });
    await selectText(cached);
    assert.equal(
      await cached.evaluate((key) => CSS.highlights.has(key), highlight),
      false,
    );
    outcome = await explain();
    await outcome
      .getByRole("heading", { name: "Site access needed" })
      .waitFor();
    await outcome.getByText("Block the original URL (Block site)").waitFor();
    await outcome.getByText(target, { exact: true }).waitFor();
    const worker = await stopWorker(context, tab, id);
    await tab.reload();
    const opening = context.waitForEvent("page");
    await tab.bringToFront();
    await tab.getByRole("link", { name: "Visit destination" }).click();
    const next = await opening;
    await next.waitForURL(target);
    assert.equal(worker.restarts(), 1);
    await worker.close();
    assert.equal((await tabs(target)).length, 1);
    assert.equal((await tabs(target))[0].active, false);
    await next.close();
    await highlighting(true);
    const restored = await context.newPage();
    await restored.goto(destination + "/history");
    await selectText(restored);
    await restored.waitForFunction((key) => CSS.highlights.has(key), highlight);
    console.log(
      "PASS mixed rules preview, cross-origin coverage, optional grants, BFCache and worker restart",
    );
  } finally {
    await context?.close();
    await fs.rm(profile, { recursive: true, force: true });
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
