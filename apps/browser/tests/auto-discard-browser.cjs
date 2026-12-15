const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const profile = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-auto-discard-"),
  );
  const extension = path.join(profile, "test-extension");
  await fs.cp(path.resolve(".output/chrome-mv3"), extension, {
    recursive: true,
  });
  const mf = require(path.join(extension, "manifest.json"));
  mf.host_permissions = ["http://localhost/*"];
  await fs.writeFile(path.join(extension, "manifest.json"), JSON.stringify(mf));
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<title>${request.url.slice(1)}</title><p>Fixture</p>`);
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const primary = `http://127.0.0.1:${port}`;
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      viewport: null,
      args: [
        "--no-proxy-server",
        "--host-resolver-rules=MAP *.test 127.0.0.1",
        "--enable-features=AllowDevtoolsConnectedDiscard",
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
    });
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const source = context.pages()[0];
    await source.goto(primary + "/starting");
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const url = await worker.evaluate(() =>
      chrome.runtime.getURL("options.html#Tab%20Discarder%7Cauto-discard"),
    );
    await page.goto(url);
    const star = page.getByRole("button", { name: "Favorite Tab Discarder" });
    await star.click();
    const favorites = page.getByRole("list", { name: "Favorite mods" });
    await favorites.getByText("Tab Discarder").waitFor();
    await page.reload();
    await favorites.getByText("Tab Discarder").waitFor();
    await star.click();
    await favorites.waitFor({ state: "hidden" });
    await page
      .getByText(/Chrome RAM rules paused/)
      .first()
      .waitFor();
    await page.getByText("Add rule", { exact: true }).click();
    assert.equal(await page.locator("#auto-discard fieldset").count(), 2);
    await page.getByRole("button", { name: "Remove rule" }).last().click();
    await page.getByRole("button", { name: "Save rules" }).click();
    await page.getByText(/Saved on this device/).waitFor();
    const key = "mods.tabs.autoDiscard.v1";
    const id = await worker.evaluate(
      async ({ key, primary }) => {
        const tab = await chrome.tabs.create({
          url: primary + "/eligible",
          active: false,
        });
        await chrome.tabs.create({
          url: primary.replace("127.0.0.1", "localhost") + "/marked",
          active: false,
        });
        const p = (await chrome.storage.local.get(key))[key];
        p.mode = "preview";
        p.batch = 3;
        p.metadata = true;
        p.recent = 0;
        p.rules[0].trigger = "idle";
        p.rules[0].idle = 1;
        await chrome.storage.local.set({ [key]: p });
        return tab.id;
      },
      { key, primary },
    );
    await page.reload();
    await page
      .getByText(/Chrome RAM rules paused/)
      .first()
      .waitFor();
    if (process.env.AUTO_CAPTURE)
      await page.screenshot({ path: process.env.AUTO_CAPTURE, fullPage: true });
    await page.getByRole("button", { name: "Preview rules" }).click();
    await page.getByText(/Preview only/).waitFor();
    assert.equal(
      await worker.evaluate(
        async (key) => Boolean(await chrome.alarms.get(key)),
        key,
      ),
      true,
    );
    async function nextReport() {
      for (let i = 0; i < 170; i++) {
        const value = await page.evaluate(
          async (key) =>
            (await chrome.storage.session.get(key + ".report"))[
              key + ".report"
            ],
          key,
        );
        if (value) return value;
        await page.waitForTimeout(500);
      }
      throw Error("Missing scheduled report");
    }
    const check = await nextReport();
    assert(
      check.rows.some((line) => line.startsWith("Would discard")),
      JSON.stringify(check),
    );
    assert.equal(
      await page.evaluate(
        async (id) => (await chrome.tabs.get(id)).discarded,
        id,
      ),
      false,
    );
    await page.getByRole("combobox", { name: "Mode", exact: true }).click();
    await page
      .getByRole("option", { name: "Discard after inactivity" })
      .click();
    await page.getByLabel("Idle time (minutes)").fill("1");
    await page
      .getByLabel("Only discard on these sites")
      .fill("127.0.0.1\nlocalhost");
    await page.getByLabel("Never discard on these sites").fill("safe.test");
    if (process.env.TIMER_CAPTURE)
      await page
        .locator("#auto-discard")
        .screenshot({ path: process.env.TIMER_CAPTURE });
    await page.getByRole("button", { name: "Save rules" }).click();
    await page.getByText(/Saved on this device · timer/).waitFor();
    assert.deepEqual(
      await page.evaluate(
        async (key) => (await chrome.storage.local.get(key))[key].timer,
        key,
      ),
      { minutes: 1, only: ["127.0.0.1", "localhost"], never: ["safe.test"] },
    );
    await page.waitForTimeout(600);
    await page.evaluate(
      (key) => chrome.alarms.create(key, { when: Date.now() + 100 }),
      key,
    );
    const actual = await nextReport();
    assert.equal(
      actual.rows.filter((row) => row.startsWith("Discarded")).length,
      3,
      JSON.stringify(actual),
    );
    // Chrome can replace the tab ID when it discards a document.
    const discarded = await page.evaluate(async () =>
      (await chrome.tabs.query({ discarded: true })).map((t) => [
        new URL(t.url).pathname,
        t.title,
      ]),
    );
    assert.equal(discarded.length, 3);
    assert.ok(
      await page.evaluate(async (key) => {
        const { cooldowns } = (
          await chrome.storage.session.get(key + ".state")
        )[key + ".state"];
        return (await chrome.tabs.query({ discarded: true })).every(
          (tab) => cooldowns[tab.id] > Date.now(),
        );
      }, key),
    );
    assert.equal(new Map(discarded).get("/marked"), "⏸︎ marked");
    console.log(
      "PASS favorites, automatic dry run and idle timer discard without native or site access",
    );
  } finally {
    await context?.close();
    server.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})();
