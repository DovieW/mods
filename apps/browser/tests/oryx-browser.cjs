const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "oryx-"));
  let context;
  try {
    const extension = path.resolve(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
    );
    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        args: [
          "--enable-unsafe-extension-debugging",
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    context.setDefaultTimeout(8_000);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const base = "chrome-extension://" + new URL(worker.url()).hostname;

    const sourceUrl =
      "https://configure.zsa.io/voyager/layouts/example/latest/4/9";
    const source = context.pages()[0];
    await source.route("https://configure.zsa.io/**", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: '<div id="app"></div><div class="popovers-container"><div class="popover"><div class="key-action"></div></div></div>',
      }),
    );
    await source.goto(sourceUrl);
    await source.evaluate(() => {
      const fixture = (window.fixture = {
        data: {
          tap: { code: "KC_LGUI" },
          hold: null,
          doubleTap: null,
          tapHold: null,
          glowColor: "blue",
        },
        writes: 0,
      });
      const key = {
        index: 9,
        isModifiable: true,
        keyUrl: location.pathname + "/",
        clear() {
          fixture.data = {};
        },
        toJSON() {
          return structuredClone(fixture.data);
        },
        $treenode: {
          applySnapshot(value) {
            fixture.writes++;
            fixture.data = structuredClone(value);
          },
        },
      };
      const layer = { title: "Macros", currentKey: key, keys: [] };
      layer.keys[9] = key;
      fixture.store = {
        layer,
        user: { logged: true, ackMacroRisks: true },
        revision: { editable: true },
      };
      document.getElementById("app").__reactContainer$fixture = {
        stateNode: {
          current: { child: { memoizedProps: { value: fixture.store } } },
        },
      };
    });
    const popup = await context.newPage();
    await popup.goto(base + "/popup.html");
    const cdp = await context.browser().newBrowserCDPSession();
    await source.bringToFront();
    const { targetInfos } = await cdp.send("Target.getTargets", {
      filter: [{ type: "tab" }],
    });
    const targetInfo = targetInfos.find(({ url }) => url === sourceUrl);
    assert.ok(targetInfo);
    await cdp.send("Extensions.triggerAction", {
      targetId: targetInfo.targetId,
      id: new URL(worker.url()).hostname,
    });

    async function open() {
      const reply = await popup.evaluate(() =>
        chrome.runtime.sendMessage({
          target: "background",
          type: "run-command",
          command: "oryx-macro",
        }),
      );

      assert.deepEqual(reply, { ok: true });
    }
    await open();
    const d = source.locator("#browser-mods-oryx"),
      text = d.locator("textarea"),
      delay = d.locator("input"),
      apply = d.getByText("Apply to draft");
    const data = () => source.evaluate(() => window.fixture.data);
    const before = await data();
    for (const invalid of ["☃", "x".repeat(25)]) {
      await text.fill(invalid);
      assert.ok(await apply.isDisabled());
    }
    await text.fill("abcd");
    await delay.fill("5001");
    assert.ok(await apply.isDisabled());
    await delay.fill("50");
    await apply.click();
    assert.deepEqual(
      (await data()).tap.macro.keys.map((k) => [k.code, k.delay]),
      [
        ["KC_A", 50],
        ["KC_B", 50],
        ["KC_C", 50],
        ["KC_D", 0],
      ],
    );
    await d.getByText("Undo").click();
    assert.deepEqual(await data(), before);
    await d.getByText("Done").click();
    await d.waitFor({ state: "detached" });
    await open();
    const ending = d.getByRole("combobox", { name: "Append key" });
    assert.equal(await ending.inputValue(), "");
    await ending.selectOption("Enter");
    await text.fill("x".repeat(24));
    assert.ok(await apply.isDisabled());
    await text.fill("dovw");
    await delay.fill("25");
    await d.getByText(/Appends Enter · 5 steps/).waitFor();
    if (process.env.MODS_ORYX_SCREENSHOT)
      await d.screenshot({ path: process.env.MODS_ORYX_SCREENSHOT });
    await apply.click();
    const entered = await data();
    assert.deepEqual(
      entered.tap.macro.keys.map((k) => [k.code, k.delay]),
      [
        ["KC_D", 25],
        ["KC_O", 25],
        ["KC_V", 25],
        ["KC_W", 25],
        ["KC_ENTER", 0],
      ],
    );
    await d.getByText("Done").click();
    await d.waitFor({ state: "detached" });
    await open();
    await ending.selectOption("Tab");
    await apply.click();
    assert.deepEqual(
      (await data()).tap.macro.keys.slice(-2).map((k) => [k.code, k.delay]),
      [
        ["KC_ENTER", 25],
        ["KC_TAB", 0],
      ],
    );
    await d.getByText("Undo").click();
    assert.deepEqual(await data(), entered);
    await d.getByText("Done").click();
    await d.waitFor({ state: "detached" });
    await open();
    await text.fill("Ab! ".repeat(6));
    await apply.click();
    const long = await data();
    assert.equal(long.tap.macro.keys.length, 24);
    assert.ok(long.tap.macro.keys[2].modifiers.leftShift);
    await d.getByText("Done").click();
    await d.waitFor({ state: "detached" });
    await open();
    await delay.fill("0");
    await apply.click();
    long.tap.macro.keys.forEach((k) => (k.delay = 0));
    assert.deepEqual(await data(), long);
    await d.getByText("Done").click();
    await d.waitFor({ state: "detached" });
    await open();
    await text.fill("b");
    await source.evaluate(
      () => (window.fixture.data.hold = { code: "KC_LCTL" }),
    );
    await apply.click();
    assert.equal((await data()).hold.code, "KC_LCTL");
    assert.equal(await source.evaluate(() => window.fixture.writes), 7);
  } finally {
    await context?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})();
