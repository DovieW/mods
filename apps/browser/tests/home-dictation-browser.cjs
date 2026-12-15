const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mods-home-"));
  const extension = path.join(profile, "extension");
  let context;
  try {
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION ?? ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    const file = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    manifest.host_permissions = ["http://*/*", "https://*/*"];
    manifest.permissions.push("nativeMessaging");
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (x) => x !== "nativeMessaging",
    );
    await fs.writeFile(file, JSON.stringify(manifest));
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      args: [
        "--disable-extensions-except=" + extension,
        "--load-extension=" + extension,
        "--host-resolver-rules=MAP * ~NOTFOUND",
      ],
    });
    context.setDefaultTimeout(6500);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const options = await context.newPage();
    await options.goto(
      "chrome-extension://" +
        new URL(worker.url()).host +
        "/options.html#Desktop%20Mods",
    );
    await options.locator("#desktop-preferences").waitFor();
    assert.equal(await options.locator("#home-dictation").count(), 0);
    await options
      .getByRole("navigation")
      .getByRole("link", { name: "Capture & share" })
      .click();
    await options
      .getByRole("link", { name: "Remote Send", exact: true })
      .click();
    const view = options.locator("#home-dictation");
    await view.getByRole("checkbox").check();
    await view
      .locator("textarea")
      .fill("example.org paste\nprivate.example.org block");
    await view.getByRole("button").click();
    await view.getByText("Site rules saved.").waitFor();
    if (process.env.MODS_HOME_PREVIEW)
      await view.screenshot({ path: process.env.MODS_HOME_PREVIEW });
    await worker.evaluate(() => {
      chrome.runtime.connectNative = () => {
        const channel = {
          onMessage: {
            addListener(fn) {
              channel.send = fn;
            },
          },
          onDisconnect: { addListener() {} },
          postMessage(v) {
            if (v.action === "dictation-focus") self.focusChannel = channel;
            else channel.reply(v);
          },
          disconnect() {
            if (self.focusChannel === channel) self.focusChannel = null;
          },
        };
        return channel;
      };
    });
    await options.waitForFunction(async () =>
      (await chrome.scripting.getRegisteredContentScripts()).some(
        (s) => s.id === "mods-home-dictation",
      ),
    );
    const page = await context.newPage();
    await page.route("https://**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<textarea></textarea><input type="password">',
      }),
    );
    async function challenge(phase) {
      return worker.evaluate(async (phase) => {
        for (let i = 0; !self.focusChannel && i < 60; i++)
          await new Promise((r) => setTimeout(r, 30));
        const port = self.focusChannel;
        if (!port) throw Error("No focused editor");
        return new Promise((resolve, reject) => {
          const id = crypto.randomUUID();
          const timer = setTimeout(() => reject(Error("Lost challenge")), 1100);
          port.reply = (v) => {
            clearTimeout(timer);
            resolve(v.answer);
          };
          port.send({ id, phase });
        });
      }, phase);
    }
    await page.goto("https://example.org/");
    await page.locator("textarea").focus();
    const start = performance.now();
    const answer = await challenge("check");
    assert.equal(answer.rule, "paste");
    assert.deepEqual(await challenge("paste"), answer);
    assert.equal(await challenge("enter"), null);
    console.log(
      "Three focus checks (ms)",
      Math.round(performance.now() - start),
    );
    await page.locator("input").focus();
    await page.waitForTimeout(80);
    assert.equal(await worker.evaluate(() => !!self.focusChannel), false);
    await page.goto("https://private.example.org/");
    await page.locator("textarea").focus();
    assert.equal((await challenge("check")).rule, "block");
    await options.bringToFront();
    await view.getByRole("checkbox").uncheck();
    await view.getByRole("button").click();
    await options.waitForFunction(
      async () =>
        !(await chrome.scripting.getRegisteredContentScripts()).some(
          (s) => s.id === "mods-home-dictation",
        ),
    );
    console.log(
      "PASS Home dictation focus, paste-only, missing paste, secret fields, site block and teardown",
    );
  } finally {
    await context?.close();
    await fs.rm(profile, { force: true, recursive: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
