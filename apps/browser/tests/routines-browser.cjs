const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const http = require("node:http");

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-routines-"));
  const extension = path.join(root, "extension");
  await fs.cp(
    process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
    extension,
    { recursive: true },
  );
  const file = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  assert.ok(manifest.commands["mods-routine-3"]);
  // Only the disposable test server is granted page access.
  manifest.host_permissions = ["http://127.0.0.1/*"];
  await fs.writeFile(file, JSON.stringify(manifest));
  const server = http.createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end("<title>Routine test</title><p>Example</p>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + server.address().port;
  const context = await chromium.launchPersistentContext(root, {
    channel: "chromium",
    headless: true,
    args: [
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const origin = "chrome-extension://" + new URL(worker.url()).host + "/";
    const saved = "1e69e6f1-f6df-41c1-9a59-2ff426a7ff88";
    const slot = "mods.routines.v1";
    const read = () =>
      worker.evaluate(
        async (k) => (await chrome.storage.local.get(k))[k],
        slot,
      );
    const errors = [];
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(8000);
    await worker.evaluate(
      ({ saved, url }) =>
        chrome.storage.local.set({
          "mods.tabs.savedGroups.v1": [
            {
              id: saved,
              title: "Research",
              color: "blue",
              urls: [url + "/restored"],
            },
          ],
        }),
      { saved, url },
    );
    await page.goto(origin + "options.html#Routines");
    const panel = page.locator(".routine-panel");
    await panel.getByText("Setup needed.", { exact: false }).waitFor();
    assert.equal(
      await panel.getByRole("button", { name: "Run", exact: true }).isEnabled(),
      false,
    );
    const shot = async (name) => {
      if (process.env.ROUTINE_SCREENSHOTS)
        await page.screenshot({
          path: path.join(process.env.ROUTINE_SCREENSHOTS, name + ".png"),
        });
    };
    await shot("routines-browser");
    await page.setViewportSize({ width: 435, height: 780 });
    await shot("routines-narrow");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    const group = panel.getByRole("combobox", { name: /Saved group/ });
    await group.click();
    await page.getByRole("listbox").waitFor();
    await page.getByRole("option", { name: /Research/ }).waitFor();
    await page.getByRole("option", { name: /Research/ }).click();
    const run = panel.getByRole("button", { name: "Run", exact: true });
    await page.waitForFunction(
      () => !document.querySelector(".routine-panel button.primary")?.disabled,
    );
    assert.equal((await read()).bindings["group/desk"], saved);
    await panel.getByRole("combobox", { name: "Slot 1" }).click();
    await page.getByRole("option", { name: "Open my desk tabs" }).click();
    await panel.getByRole("button", { name: "Disable routine" }).click();
    await panel.getByRole("button", { name: "Enable routine" }).waitFor();
    assert.equal(await run.isEnabled(), false);
    await panel.getByRole("button", { name: "Enable routine" }).click();
    await panel.getByRole("button", { name: "Disable routine" }).waitFor();
    assert.equal((await read()).slots[0], "desk");
    const opened = context.waitForEvent("page", { timeout: 8000 });
    await run.focus();
    await run.press("Enter");
    const restored = await opened;
    restored.setDefaultTimeout(8000);
    await restored.waitForURL(url + "/restored");
    await page.bringToFront();
    await panel
      .getByText(/Open my desk tabs · ok/)
      .first()
      .waitFor();
    const first = (await read()).history[0];
    assert.equal(first.source, "options");
    assert.equal(first.steps[0].action, "tabs.open-group");
    assert.ok(!JSON.stringify(first).includes(saved));
    assert.ok(!JSON.stringify(first).includes(url));
    await panel.getByText("New routine", { exact: true }).click();
    await panel
      .getByRole("textbox", { name: "Name", exact: true })
      .fill("Pause the room");
    await panel.getByRole("combobox", { name: "Action", exact: true }).click();
    await page.getByRole("option", { name: /Pause media/ }).click();
    await panel.getByRole("button", { name: "Create routine" }).click();
    await panel
      .getByRole("button", { name: "Allow access to all sites" })
      .waitFor();
    assert.equal(await run.isEnabled(), false);
    const untrusted = await context.newPage();
    await untrusted.goto(origin + "launcher.html");
    const message = {
      target: "background",
      type: "routine",
      action: "run",
      id: "desk",
      inputs: {},
    };
    const denied = await untrusted.evaluate(
      (m) => chrome.runtime.sendMessage(m).catch(() => null),
      message,
    );
    assert.ok(!denied?.ok);
    await untrusted.close();
    await restored.bringToFront();
    const palette = await page.evaluate(() =>
      chrome.runtime.sendMessage({
        target: "background",
        type: "run-command",
        command: "open-palette",
      }),
    );
    assert.ok(palette.ok);
    const frame = restored
      .frames()
      .find((f) => f.url().includes("/launcher.html"));
    assert.ok(frame, "palette opened in the originating page");
    const search = frame.getByRole("combobox").first();
    await search.fill("my desk tabs");
    const next = context.waitForEvent("page", { timeout: 8000 });
    await frame.getByRole("option", { name: /Open my desk tabs/ }).click();
    await (await next).waitForURL(url + "/restored");
    await page.bringToFront();
    await page.waitForFunction(
      async (slot) =>
        (await chrome.storage.local.get(slot))[slot]?.history?.[0]?.source ===
        "palette",
      slot,
    );
    const publisher = panel.locator(
      'section[aria-labelledby="routine-publisher"]',
    );
    const input = publisher.locator('input[type="file"]');
    const fixture = (name) =>
      path.join(__dirname, "../../../shared/actions/tests", name + ".json");
    const before = await read();
    await input.setInputFiles(fixture("obsidian"));
    await publisher.getByText("Incompatible bundle").waitFor();
    assert.deepEqual(
      await read(),
      before,
      "wrong platform cannot change settings",
    );
    await input.setInputFiles(fixture("browser"));
    const trust = publisher.getByRole("button", { name: "Trust publisher" });
    await trust.waitFor();
    assert.deepEqual(
      await read(),
      before,
      "preview does not trust the publisher",
    );
    await trust.click();
    await publisher.getByText(/Revision 17 · File import/).waitFor();
    const accepted = await read();
    assert.equal(accepted.managed.routines[0].name, "Published desk");
    assert.deepEqual(accepted.history, before.history);
    assert.deepEqual(accepted.slots, before.slots);
    assert.deepEqual(accepted.bindings, before.bindings);
    assert.deepEqual(accepted.local, before.local);
    const changed = JSON.parse(await fs.readFile(fixture("browser"), "utf8"));
    changed.payload = Buffer.from("{}").toString("base64");
    await input.setInputFiles({
      name: "tampered.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(changed)),
    });
    await publisher.getByText("Invalid signature").waitFor();
    assert.deepEqual(
      await read(),
      accepted,
      "tamper preserves the last good library",
    );
    await publisher
      .getByRole("button", { name: /Disconnect and remove/ })
      .click();
    await publisher
      .getByRole("button", { name: "Connect Desktop Mods" })
      .waitFor();
    assert.deepEqual(await read(), before);
    assert.deepEqual(errors, []);
    console.log(
      "Routine binding, disable, slot, history, launch and permission checks passed.",
    );
  } finally {
    await context.close();
    server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
