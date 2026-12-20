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
    // Setting storage starts registration asynchronously. This test navigates
    // with automatic dark mode already enabled, so wait for both launch paths.
    await worker.evaluate(async () => {
      const deadline = performance.now() + 6000;
      while (performance.now() < deadline) {
        const scripts = await chrome.scripting.getRegisteredContentScripts();
        if (
          ["native-dark.js", "dark-start.js"].every((file) =>
            scripts.some(
              (entry) =>
                entry.js?.includes(file) && entry.matches.includes("*://*/*"),
            ),
          )
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw Error("Automatic dark mode did not finish registration.");
    });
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
    const sample =
      '<script>window.early=getComputedStyle(document.documentElement,"::before").backgroundColor; window.base=getComputedStyle(document.body).backgroundColor</script>';
    await page.route("https://accounts.google.com/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          "<!doctype html><style>html,body{background:white;min-height:100vh}</style><body>First visit" +
          sample,
      }),
    );
    await page.goto("https://accounts.google.com/");
    assert.equal(
      await page.evaluate(() => window.early),
      "rgba(13, 17, 23, 0.93)",
    );
    await page.waitForFunction(() =>
      document.documentElement.hasAttribute("data-darkreader-mode"),
    );
    // Notice preferences must not control repeat-visit protection.
    const protectedHost = async (expected, full = false) => {
      await assert.doesNotReject(async () => {
        for (let attempt = 0; attempt < 100; attempt++) {
          const registered = await worker.evaluate(async (full) => {
            const scripts =
              await chrome.scripting.getRegisteredContentScripts();
            return scripts.some(
              (s) =>
                s.runAt === "document_start" &&
                (!full || s.matches.includes("https://test0.example/*")) &&
                s.js?.includes("dark-known.js") &&
                s.matches.includes("https://accounts.google.com/*"),
            );
          }, full);
          if (registered === expected) return;
          await page.waitForTimeout(40);
        }
        assert.fail("Unexpected dark-start registration");
      });
    };
    await protectedHost(true);
    // A well-used host must still work past the old 512-entry notice limit.
    await worker.evaluate(async () => {
      const key = "mods.autoDark.learned";
      const sites = (await chrome.storage.local.get(key))[key];
      if (!sites.includes("accounts.google.com"))
        throw Error("Missing first visit");
      await chrome.storage.local.set({
        [key]: [
          "accounts.google.com",
          ...Array.from(
            { length: 10000 - sites.length },
            (_, i) => "test" + i + ".example",
          ),
          ...sites.filter((s) => s !== "accounts.google.com"),
        ],
      });
    });

    await protectedHost(true, true);
    assert.equal(
      await worker.evaluate(
        async () =>
          (await chrome.storage.local.get("mods.autoDark.notified"))[
            "mods.autoDark.notified"
          ],
      ),
      undefined,
    );
    await page.route("https://accounts.google.com/revisit*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          "<!doctype html><style>html,body{background:" +
          (route.request().url().endsWith("night") ? "#111" : "white") +
          ";min-height:100vh}</style><body>Revisit" +
          sample,
      }),
    );
    // Delay a parser-blocking script with a full-viewport white panel
    // already present. Protection must cover the panel at every frame.
    await page.route("https://accounts.google.com/hold.js", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.fulfill({ contentType: "text/javascript", body: "void 0" });
    });
    await page.route("https://accounts.google.com/slow", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><style>body{background:white}main{position:fixed;inset:0;background:white}</style><body><main>Loading app</main><script>
      window.flashes=0;window.paints=0;
      function watch(){
        const cover=getComputedStyle(document.documentElement,"::before");
        const color=getComputedStyle(document.querySelector("main")).backgroundColor;
        if(cover.content==="none" && color==="rgb(255, 255, 255)") window.flashes++;
        if(++window.paints<180) requestAnimationFrame(watch);
      }
      requestAnimationFrame(watch)
      </script><script src="/hold.js"></script>`,
      }),
    );
    await page.goto("https://accounts.google.com/slow", {
      waitUntil: "commit",
    });
    await page.waitForFunction(
      () =>
        document.documentElement.hasAttribute("data-darkreader-mode") &&
        getComputedStyle(document.documentElement, "::before").content ===
          "none",
    );
    assert.equal(await page.evaluate(() => document.readyState), "loading");
    await page.waitForLoadState("load");
    assert.ok((await page.evaluate(() => window.paints)) > 1);
    assert.equal(await page.evaluate(() => window.flashes), 0);
    for (const night of [false, true]) {
      await page.goto(
        "https://accounts.google.com/revisit" + (night ? "night" : ""),
      );
      assert.equal(
        await page.evaluate(() => window.early),
        "rgba(13, 17, 23, 0.93)",
      );
      assert.equal(await page.evaluate(() => window.base), "rgb(24, 26, 27)");
      await page.waitForFunction(
        (night) =>
          night
            ? getComputedStyle(document.body).backgroundColor ===
              "rgb(17, 17, 17)"
            : document.documentElement.hasAttribute("data-darkreader-mode"),
        night,
      );
      if (!night) {
        // Wait for verified rendering to refresh recency before navigating.
        await page.waitForTimeout(500);
      }
      assert.equal(
        await page.evaluate(() =>
          document.documentElement.hasAttribute("data-darkreader-mode"),
        ),
        !night,
      );
    }
    await page.goto("https://extra.example/");
    await page.waitForFunction(() =>
      document.documentElement.hasAttribute("data-darkreader-mode"),
    );
    for (let i = 0; i < 100; i++) {
      if (
        await worker.evaluate(async () =>
          (await chrome.storage.local.get("mods.autoDark.learned"))[
            "mods.autoDark.learned"
          ].includes("extra.example"),
        )
      )
        break;
      await page.waitForTimeout(40);
    }
    const learned = await worker.evaluate(
      async () =>
        (await chrome.storage.local.get("mods.autoDark.learned"))[
          "mods.autoDark.learned"
        ],
    );
    assert.equal(
      learned.filter((site) => site === "accounts.google.com").length,
      1,
    );
    assert.equal(learned.length, 10000);
    assert(!learned.includes("test0.example"));
    assert(learned.includes("extra.example"));
    await worker.evaluate(() =>
      chrome.storage.local.set({
        "mods.autoDark.excluded": ["accounts.google.com"],
      }),
    );
    await protectedHost(false);
    await page.goto("https://accounts.google.com/revisit");
    assert.equal(await page.evaluate(() => window.early), "rgba(0, 0, 0, 0)");
    assert.equal(await page.evaluate(() => window.base), "rgb(255, 255, 255)");
    const options = await ctx.newPage();
    options.setDefaultTimeout(6000);
    await options.goto(
      "chrome-extension://" +
        new URL(worker.url()).host +
        "/options.html#Dark%20mode",
    );
    const search = options.getByLabel("Find an automatic rule");
    await search.fill("extra.example");
    await options
      .getByRole("button", { name: "Never darken extra.example", exact: true })
      .click();
    await options
      .getByRole("button", { name: "Remove exclusion for extra.example" })
      .waitFor();
    await search.fill("test999.example");
    await options
      .getByRole("button", { name: "Forget test999.example", exact: true })
      .click();
    await options.getByText("No matching hostnames.").waitFor();
    await search.fill("test998.example");
    await options
      .getByRole("button", {
        name: "Always darken test998.example",
        exact: true,
      })
      .click();
    await options
      .getByRole("button", { name: "Reset dark mode for test998.example" })
      .waitFor();
    await options.close();
    // Check the rendered output. An engine marker alone can hide a failed theme.
    await worker.evaluate(() =>
      chrome.storage.local.set({
        "mods.autoDark.appearance.v1": { notice: true },
      }),
    );
    await page.route("https://*.fixture.test/**", (route) => {
      const host = new URL(route.request().url()).hostname;
      const locked = host.startsWith("locked");
      const late = host.startsWith("late");
      return route.fulfill({
        contentType: "text/html",
        body:
          (host.startsWith("blocked")
            ? '<!doctype html><html style="filter:none!important"><head>'
            : "<!doctype html><head>") +
          (locked ? '<meta name="darkreader-lock">' : "") +
          "<style>html,body{min-height:100vh;margin:0;background:white;color:black}</style></head><body>Article" +
          (late
            ? '<div id="cover" style="position:fixed;inset:0;background:#111"></div><script>setTimeout(()=>document.querySelector("#cover").remove(),350)</script>'
            : '<div style="position:fixed;inset:0;background:white!important;color:black!important">Panel</div>'),
      });
    });
    const popup = await ctx.newPage();
    await popup.goto(new URL("popup.html", worker.url()).href);
    await page.bringToFront();
    const toggle = async () => {
      assert.deepEqual(
        await popup.evaluate(() =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "run-command",
            command: "toggle-site-dark",
          }),
        ),
        { ok: true },
      );
    };
    const inversion = (enabled) =>
      page.waitForFunction(
        (expected) =>
          getComputedStyle(document.documentElement).filter.includes(
            "invert(1)",
          ) === expected,
        enabled,
      );
    for (const host of ["locked", "panel"]) {
      await page.goto("https://" + host + ".fixture.test/");
      await page
        .locator('[data-browser-mods-notice="Dark mode applied"]')
        .waitFor();
      await inversion(true);
      await toggle();
      await inversion(false);
      await toggle();
      await inversion(true);
      await page.reload();
      await inversion(true);
    }
    await page.goto("https://late.fixture.test/");
    await page.waitForFunction(
      () =>
        getComputedStyle(document.body).backgroundColor === "rgb(24, 26, 27)",
    );
    await page
      .locator('[data-browser-mods-notice="Dark mode applied"]')
      .waitFor();
    await page.goto("https://blocked.fixture.test/");
    await page.waitForTimeout(900);
    await inversion(false);
    assert.equal(await page.locator("[data-browser-mods-notice]").count(), 0);
    for (const key of ["mods.autoDark.learned", "mods.autoDark.notified"]) {
      assert.equal(
        await worker.evaluate(
          async (key) =>
            (await chrome.storage.local.get(key))[key]?.includes(
              "blocked.fixture.test",
            ) ?? false,
          key,
        ),
        false,
      );
    }
    await toggle();
    assert.equal(
      await worker.evaluate(async () =>
        (await chrome.storage.local.get("mods.autoDark.forced"))[
          "mods.autoDark.forced"
        ].includes("blocked.fixture.test"),
      ),
      true,
    );
    await popup.close();

    console.log(
      "PASS Amazon and Gmail site styles, dynamic rows, focus, images, palette changes, exclusions and general fallback",
    );
  } finally {
    await ctx?.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
})();
