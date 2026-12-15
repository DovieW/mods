const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mods-popup-views-"));
  const extension = path.resolve(".output/chrome-mv3");
  let context;
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<title>${request.url.slice(1)}</title>`);
  });
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const site = "http://127.0.0.1:" + server.address().port;
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      viewport: null,
      args: [
        "--enable-features=AllowDevtoolsConnectedDiscard",
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
    });
    context.setDefaultTimeout(8000);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const base = `chrome-extension://${new URL(worker.url()).host}`;
    const getSync = (name) =>
      worker.evaluate(
        async (name) =>
          (await chrome.storage.sync.get("mods.ui.v1." + name))[
            "mods.ui.v1." + name
          ],
        name,
      );
    const editor = await context.newPage();
    await editor.goto(base + "/options.html#Toolbar%20popup");
    const preview = editor.getByRole("region", { name: "Popup preview" });
    const pickerSearch = editor.getByRole("combobox", {
      name: "Search popup items",
    });
    const add = async (label, expanded = false) => {
      await editor.getByRole("button", { name: "Add an item" }).click();
      await pickerSearch.fill(label);
      await editor.getByRole("option", { name: label, exact: true }).click();
      await editor
        .getByRole("heading", { name: "Preview " + label, exact: true })
        .waitFor();
      if (expanded) {
        await editor
          .getByRole("button", { name: "Start expanded", exact: true })
          .click();
      }
      await editor.getByRole("button", { name: "Add mini view" }).click();
      await editor
        .getByRole("list", { name: "Popup item order" })
        .getByText(label, { exact: true })
        .waitFor();
    };
    await editor.getByRole("button", { name: "Add an item" }).click();
    await pickerSearch.fill("quick");
    await editor
      .getByRole("option", { name: "Quick Bookmark", exact: true })
      .click();
    await editor
      .getByRole("button", { name: "Add mini view", exact: true })
      .press("Escape");
    assert.equal(await pickerSearch.inputValue(), "quick");
    await editor.waitForFunction(
      () =>
        document.activeElement?.getAttribute("placeholder") ===
        "Search popup items…",
    );
    await pickerSearch.press("Escape");
    await pickerSearch.waitFor({ state: "detached" });
    await add("Performance", true);
    await add("Screenshots");
    assert.deepEqual(await getSync("popupModes"), {
      "performance-monitor": "expanded",
      "screenshot-tools": "compact",
    });
    assert.equal(await preview.locator("[inert]").count(), 1);
    await preview.getByText("Chrome CPU 9%", { exact: true }).waitFor();
    const order = editor.getByRole("list", { name: "Popup item order" });
    await order
      .getByRole("button", { name: "Reorder Screenshots", exact: true })
      .dragTo(order.getByRole("listitem").first(), {
        targetPosition: { x: 32, y: 8 },
      });
    await editor.waitForFunction(
      () =>
        document.querySelector(".popup-editor-row strong")?.textContent ===
        "Screenshots",
    );
    assert.deepEqual(await getSync("popupItems"), [
      "screenshot-tools",
      "performance-monitor",
    ]);
    await editor
      .getByRole("combobox", { name: "Screenshots presentation" })
      .click();
    await editor.getByRole("option", { name: "Expanded", exact: true }).click();
    await preview.locator(".mini-screenshot").waitFor();
    await add("Quick Bookmark");
    await add("Tab Discarder", true);
    await add("Middle-click search");
    await add("Link opening rules");
    await add("RDP download helper");
    await preview.getByText("Automatic download on", { exact: true }).waitFor();
    await editor.getByRole("button", { name: "Remove Performance" }).click();
    await preview
      .getByText("Chrome CPU 9%", { exact: true })
      .waitFor({ state: "detached" });

    await worker.evaluate(() =>
      chrome.storage.local.set({
        "mods.middleClickSearch.v1": {
          enabled: true,
          template: "https://duckduckgo.com/?q=%s",
        },
      }),
    );
    const popup = await context.newPage();
    const errors = [];
    popup.on("pageerror", (error) => errors.push(error.message));
    const source = await context.newPage();
    await source.goto(site + "/source");
    const victim = await worker.evaluate(
      async (url) =>
        (
          await chrome.tabs.create({
            active: false,
            url,
          })
        ).id,
      site + "/previewed",
    );
    await source.bringToFront();
    await popup.goto(base + "/popup.html");
    const mini = (id) => popup.locator(`[data-popup-item="${id}"]`);
    await mini("middle-click-search")
      .getByText(/DuckDuckGo · Site access needed/)
      .waitFor();
    await mini("middle-click-search")
      .getByRole("button", { name: "Turn off search gesture" })
      .click();
    await mini("middle-click-search")
      .getByText(/Gesture off/)
      .waitFor();
    assert.equal(await mini("rdp-tools").count(), 0);
    await mini("screenshot-tools").locator(".mini-screenshot").waitFor();
    await mini("screenshot-tools")
      .getByRole("button", { name: "Screenshots", exact: true })
      .click();
    await mini("screenshot-tools")
      .locator(".mini-screenshot")
      .waitFor({ state: "detached" });
    assert.equal((await getSync("popupModes"))["screenshot-tools"], "expanded");
    await mini("quick-bookmark")
      .getByRole("button", { name: "Save bookmark", exact: true })
      .waitFor();
    assert.equal(
      await mini("quick-bookmark")
        .getByRole("button", { name: "Quick Bookmark", exact: true })
        .count(),
      0,
    );
    await mini("quick-bookmark")
      .getByRole("button", { name: "Save bookmark", exact: true })
      .click();
    await popup
      .getByRole("combobox", { name: "Search folders", exact: true })
      .waitFor();
    await popup.getByRole("button", { name: "Back", exact: true }).click();

    const discard = mini("tab-discarder");
    await popup.waitForFunction(
      async (id) => (await chrome.tabs.get(id)).status === "complete",
      victim,
    );
    await source.bringToFront();
    await discard
      .getByRole("button", { name: "Discard from 127.0.0.1…", exact: true })
      .click();
    await discard.getByText("previewed", { exact: true }).waitFor();
    assert.equal(
      await discard
        .getByRole("button", { name: "Discard in this window…" })
        .isVisible(),
      false,
    );
    await discard.getByRole("button", { name: "Cancel preview" }).click();
    await popup.waitForFunction(
      () => document.activeElement?.textContent === "Discard from 127.0.0.1…",
    );
    await discard
      .getByRole("button", { name: "Discard in this window…" })
      .click();
    await discard.getByText("previewed", { exact: true }).waitFor();
    // The worker must reject a plan whose original source navigated.
    const plan = await worker.evaluate(async (id) => {
      const tab = await chrome.tabs.get(id);
      const source = (
        await chrome.tabs.query({
          active: true,
          lastFocusedWindow: true,
          windowType: "normal",
        })
      )[0];
      return {
        popupSource: {
          id: source.id,
          windowId: source.windowId,
          url: source.url,
          scope: "window",
        },
        sourceTabId: source.id,
        tabs: [{ id, url: tab.url, windowId: tab.windowId }],
        includeActive: false,
        includePinned: false,
        includeAudible: false,
      };
    }, victim);
    for (const scope of ["current", "browser"]) {
      const widened = await popup.evaluate(
        (plan) =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "discard-tabs",
            plan,
          }),
        {
          ...plan,
          includeActive: true,
          popupSource: { ...plan.popupSource, scope },
        },
      );
      assert.deepEqual(widened, { ok: false, code: "invalid_target" });
    }
    await source.goto(site + "/changed");
    const rejected = await popup.evaluate(
      (plan) =>
        chrome.runtime.sendMessage({
          target: "background",
          type: "discard-tabs",
          plan,
        }),
      plan,
    );
    assert.deepEqual(rejected, { ok: false, code: "invalid_target" });
    assert.equal(
      await worker.evaluate(
        async (id) => (await chrome.tabs.get(id)).discarded,
        victim,
      ),
      false,
    );
    await discard
      .getByRole("button", { name: "Discard 1 tab", exact: true })
      .waitFor({ state: "detached" });
    await discard
      .getByRole("button", { name: "Discard across all windows…" })
      .click();
    await discard
      .getByRole("button", { name: "Discard 1 tab", exact: true })
      .click();
    await discard
      .getByText("Discarded 1 · Skipped 0", { exact: true })
      .waitFor();
    const discarded = await worker.evaluate(
      async (url) =>
        (await chrome.tabs.query({ discarded: true })).some(
          (tab) => tab.url === url,
        ),
      site + "/previewed",
    );
    assert.equal(discarded, true);

    const sourceId = await worker.evaluate(
      async (url) =>
        (await chrome.tabs.query({ windowType: "normal" })).find(
          (tab) => tab.url === url,
        )?.id,
      site + "/changed",
    );
    const rulePagePromise = context.waitForEvent("page");
    await mini("link-opening-rules")
      .getByRole("button", { name: "Add rule for this site" })
      .click();
    const rulePage = await rulePagePromise;
    const clickedFrom = rulePage.getByRole("textbox", { name: "Clicked from" });
    await clickedFrom.waitFor();
    assert.equal(await clickedFrom.inputValue(), site);
    assert.equal(
      await rulePage
        .getByRole("textbox", { name: "Destination domain" })
        .inputValue(),
      "",
    );
    await rulePage.close();

    const currentPopup = await context.newPage();
    await source.bringToFront();
    await currentPopup.goto(base + "/popup.html");
    const currentDiscard = currentPopup.locator(
      '[data-popup-item="tab-discarder"]',
    );
    await currentDiscard
      .getByRole("button", { name: "Discard current tab…" })
      .click();
    await currentDiscard.getByText("changed", { exact: true }).waitFor();
    assert.equal(
      await worker.evaluate(
        async (id) => (await chrome.tabs.get(id)).discarded,
        sourceId,
      ),
      false,
    );
    await currentDiscard
      .getByRole("button", { name: "Discard 1 tab", exact: true })
      .click();
    await currentPopup.waitForFunction(
      async (url) =>
        (await chrome.tabs.query({ discarded: true })).some(
          (tab) => tab.url === url,
        ),
      site + "/changed",
    );
    assert.deepEqual(errors, []);
    await add("Full-page screenshots");
    await preview
      .getByText("Fast full-page capture", { exact: true })
      .waitFor();
    await preview
      .getByText("Scroll and stitch full page", { exact: true })
      .waitFor();

    console.log(
      "PASS mini-view previews, sorting, presentation sync, contextual views, permission state, bookmark return, and scoped discard confirmation",
    );
  } finally {
    await context?.close();
    server.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
