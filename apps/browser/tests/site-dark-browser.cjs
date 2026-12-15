const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const row =
  '<tr class="zA zE"><td class="yX"><span class="yP">Bookshop</span></td><td class="xY"><span class="bog">Your order</span> <span class="y2">has shipped</span></td></tr>';
const gmail =
  '<header role="banner">Search mail</header><main role="main"><table class="F cf zt"><tbody>' +
  row.repeat(200) +
  '</tbody></table><div class="a3s"><p>Plain message</p><table bgcolor="#fff"><tr><td style="color:black">HTML mail</td></tr></table></div></main>';
const amazon =
  '<header style="height:22vh;background:#093;color:white">Amazon</header><main id="dp"><h1 id="productTitle">Soul Therapy</h1><div id="bookDescription_feature_div"><p>Book description</p></div><div id="buybox" class="a-box"><span class="a-price">$24.99</span><button id="add-to-cart-button">Add to cart</button></div><img alt="Cover" src="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'100\' height=\'100\'%3E%3Crect width=\'100\' height=\'100\' fill=\'red\'/%3E%3C/svg%3E"></main>';
(async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mods-site-style-"));
  const ext = path.join(dir, "extension");
  let ctx;
  try {
    await fs.cp(".output/chrome-mv3", ext, { recursive: true });
    const file = path.join(ext, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    manifest.host_permissions = ["*://*/*"];
    await fs.writeFile(file, JSON.stringify(manifest));
    ctx = await chromium.launchPersistentContext(path.join(dir, "user"), {
      channel: "chromium",
      headless: true,
      args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext],
    });
    const worker =
      ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
    await worker.evaluate(() =>
      chrome.storage.local.set({
        "mods.autoDark.enabled": true,
        "mods.autoDark.appearance.v1": { notice: false },
      }),
    );
    const page = ctx.pages()[0];
    page.setDefaultTimeout(6000);
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          "<!doctype html><style>html,body,main{margin:0;background:white;color:#111;min-height:100vh} .zA,.a-box{background:white;color:#111} .y2,.a-price{color:#333}table{width:100%}button{background:#ffd814;color:#111}</style>" +
          (new URL(route.request().url()).hostname === "www.amazon.com"
            ? amazon
            : gmail),
      }),
    );
    await page.goto("https://mail.google.com/mail/u/0/");
    await page.waitForFunction(
      () =>
        getComputedStyle(document.body).backgroundColor !==
        "rgb(255, 255, 255)",
    );
    const session = await ctx.newCDPSession(page);
    await session.send("Performance.enable");
    const metrics = async () =>
      Object.fromEntries(
        (await session.send("Performance.getMetrics")).metrics.map((m) => [
          m.name,
          m.value,
        ]),
      );
    const before = await metrics();
    await page.evaluate(async (row) => {
      const body = document.querySelector("tbody");
      for (let i = 0; i < 40; i++) {
        body.insertAdjacentHTML("afterbegin", row.repeat(20));
        for (let j = 0; j < 20; j++) body.lastElementChild.remove();
        await new Promise(requestAnimationFrame);
      }
    }, row);
    const after = await metrics();
    for (const key of ["ScriptDuration", "TaskDuration", "RecalcStyleDuration"])
      console.log(key, Math.round((after[key] - before[key]) * 1000), "ms");
    const read = (selector, property) =>
      page
        .locator(selector)
        .first()
        .evaluate((el, key) => getComputedStyle(el)[key], property);
    const verifyStatic = async () => {
      assert.equal(
        await page
          .locator("style.darkreader,html[data-darkreader-mode]")
          .count(),
        0,
      );
      assert.equal(await read("html", "filter"), "none");
      assert.equal(await read("body", "backgroundColor"), "rgb(24, 26, 27)");
    };
    await verifyStatic();
    assert.equal(await read(".bog", "color"), "rgb(232, 230, 227)");
    assert.equal(await read(".a3s td", "color"), "rgb(0, 0, 0)");
    assert.equal(
      await read(".a3s table", "backgroundColor"),
      "rgb(255, 255, 255)",
    );
    for (const [rules, expected] of [
      [
        [{ selector: ".bog", property: "color", value: "#abcdef" }],
        "rgb(171, 205, 239)",
      ],
      [[], "rgb(232, 230, 227)"],
    ]) {
      await worker.evaluate(
        (rules) =>
          chrome.storage.local.set({
            "mods.autoDark.siteStyles.v1": { "mail.google.com": rules },
          }),
        rules,
      );
      await page.waitForFunction(
        (expected) =>
          getComputedStyle(document.querySelector(".bog")).color === expected,
        expected,
      );
      await verifyStatic();
    }
    const first = page.locator(".zA").first();
    await first.evaluate((el) => {
      el.classList.remove("zE");
      el.tabIndex = 0;
    });
    const normal = await read(".zA", "backgroundColor");
    await first.evaluate((el) => el.classList.add("x7"));
    assert.notEqual(await read(".zA", "backgroundColor"), normal);
    await page.keyboard.press("Tab");
    assert.equal(await read(".zA", "outlineStyle"), "solid");
    await page.goto("https://www.amazon.com/dp/example");
    await page.waitForFunction(
      () =>
        getComputedStyle(document.body).backgroundColor !==
        "rgb(255, 255, 255)",
    );
    await verifyStatic();
    assert.equal(await read("#productTitle", "color"), "rgb(232, 230, 227)");
    assert.equal(await read(".a-price", "color"), "rgb(232, 230, 227)");
    assert.equal(await read("img", "filter"), "none");
    assert.equal(await read("button", "backgroundColor"), "rgb(255, 216, 20)");
    await worker.evaluate(() =>
      chrome.storage.local.set({
        "mods.autoDark.appearance.v1": {
          notice: false,
          theme: { darkSchemeBackgroundColor: "#102030" },
        },
      }),
    );
    await page.waitForFunction(
      () =>
        getComputedStyle(document.body).backgroundColor === "rgb(16, 32, 48)",
    );
    await worker.evaluate(() =>
      chrome.storage.local.set({
        "mods.autoDark.excluded": ["www.amazon.com"],
      }),
    );
    await page.waitForFunction(
      () =>
        getComputedStyle(document.body).backgroundColor ===
        "rgb(255, 255, 255)",
    );
    assert.equal(await read("#productTitle", "color"), "rgb(17, 17, 17)");
    await page.goto("https://accounts.google.com/");
    await page.waitForFunction(() =>
      document.documentElement.hasAttribute("data-darkreader-mode"),
    );
    console.log(
      "PASS Amazon and Gmail site styles, dynamic rows, focus, images, palette changes, exclusions and general fallback",
    );
  } finally {
    await ctx?.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
})();
