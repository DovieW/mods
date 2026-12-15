const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const fixture = (mode) => `<!doctype html><form data-chatgpt-composer>
  <div id="prompt-textarea" contenteditable="true"></div>
  <div data-composer-attachments></div>
  <button type="button" data-testid="send-button" disabled>Send</button>
</form><script>
  const editor = document.querySelector('#prompt-textarea');
  const tray = document.querySelector('[data-composer-attachments]');
  const send = document.querySelector('button');
  const update = () => { send.disabled = !editor.innerText.trim() && !tray.children.length };
  editor.addEventListener('input', update);
  editor.addEventListener('paste', event => {
    for (const file of event.clipboardData.files) {
      const card = document.createElement('div');
      if ('${mode}' === 'blob-preview') {
        const preview = document.createElement('img');
        preview.src = URL.createObjectURL(file);
        card.append(preview);
      } else {
        card.dataset.filename = file.name;
        card.textContent = file.name;
      }
      card.setAttribute('aria-busy','true');
      tray.append(card);
      setTimeout(() => {
        card.removeAttribute('aria-busy');
        if ('${mode}' === 'upload-error') card.dataset.state = 'error';
        update();
      }, 100);
    }
  });
  send.addEventListener('click', () => {
    if ('${mode}' === 'uncertain') return;
    const message = document.createElement('div');
    message.dataset.messageAuthorRole = 'user';
    const text = document.createElement('div');
    text.textContent = editor.innerText;
    message.append(text, ...tray.children);
    document.body.append(message);
    editor.textContent = '';
    update();
  });
</script>`;

(async () => {
  const run = await fs.mkdtemp(path.join(os.tmpdir(), "new-tab-browser-"));
  const source = path.resolve(".output/chrome-mv3");
  const extension = path.join(run, "extension");
  await fs.cp(source, extension, { recursive: true });
  const file = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(manifest.chrome_url_overrides.newtab, "newtab.html");
  assert.equal(manifest.icons[16], "logo16.png");
  assert.deepEqual(manifest.icons, manifest.action.default_icon);
  assert.equal(manifest.action.default_icon[16], "logo16.png");
  manifest.host_permissions = ["https://chatgpt.com/*"];
  await fs.writeFile(file, JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext(
    path.join(run, "profile"),
    {
      channel: "chromium",
      headless: true,
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        "--host-resolver-rules=MAP chatgpt.com ~NOTFOUND",
      ],
    },
  );
  const sample = path.join(source, "logo48.png");
  let mode = "normal";
  let requests = 0;
  await context.route(/^https:\/\/chatgpt\.com\//, (route) => {
    requests++;
    if (mode === "sign-in" && route.request().url() === "https://chatgpt.com/")
      return route.fulfill({
        status: 302,
        headers: { location: "/auth/login" },
      });
    return route.fulfill({ contentType: "text/html", body: fixture(mode) });
  });
  try {
    const page = context.pages()[0];
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.install({ time: new Date(2026, 10, 30, 23, 59, 40) });
    await page.clock.pauseAt(new Date(2026, 10, 30, 23, 59, 45));
    await page.goto("chrome://newtab/");
    const lineup = (tab) =>
      tab
        .locator("a.background-mark")
        .evaluateAll((marks) =>
          marks.map((mark) => mark.getAttribute("aria-label")),
        );
    const firstDay = await lineup(page);
    assert.ok(firstDay.length > 0);
    const expandedResources = (tab) =>
      tab.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .filter(({ name }) => /expanded-logos/.test(name))
          .map(({ name }) => name),
      );
    assert.deepEqual(await expandedResources(page), []);
    async function checkWave(tab) {
      const wave = await tab.locator(".logo-highlight").evaluateAll((logos) =>
        logos.map((logo) => {
          const { left, top, right, bottom } = logo.getBoundingClientRect();
          const effect = logo.getAnimations()[0].effect;
          const timing = effect.getTiming();
          return {
            left,
            visible:
              left >= 0 &&
              top >= 0 &&
              right <= innerWidth &&
              bottom <= innerHeight,
            delay: timing.delay / 1000,
            repeats: timing.iterations === Infinity,
            band: effect
              .getKeyframes()
              .filter(({ opacity }) => Number(opacity) > 0)
              .at(-1).computedOffset,
          };
        }),
      );
      wave.sort((a, b) => a.left - b.left);
      assert.ok(
        wave.length >= 2,
        "Confirm that the wave uses several visible logos",
      );
      assert.ok(
        wave.every(({ visible }) => visible),
        "Skip offscreen patches",
      );
      assert.ok(
        wave.every(
          ({ delay }, index) =>
            index === 0 || delay >= wave[index - 1].delay - 0.02,
        ),
        "The wave travels left to right",
      );
      assert.ok(wave.every(({ repeats, band }) => repeats && band <= 0.15));
    }
    const highlights = page.locator(".logo-highlight");
    await highlights.first().waitFor();
    await page
      .getByRole("button", { name: "Pause background animation" })
      .click();
    assert.equal(await highlights.count(), 0);
    await page
      .getByRole("button", { name: "Play background animation" })
      .click();
    await highlights.first().waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page
      .getByRole("button", { name: "Pause background animation" })
      .waitFor({ state: "hidden" });
    assert.equal(
      await highlights.evaluateAll(
        (logos) => logos.flatMap((logo) => logo.getAnimations()).length,
      ),
      0,
    );
    const prompt = page.getByRole("textbox", { name: "Ask ChatGPT" });
    const status = page.getByRole("status");
    const submit = page.getByRole("button", { name: "Send to ChatGPT" });
    await prompt.waitFor();
    await page.getByRole("heading", { name: "ChatGPT", exact: true }).waitFor();
    await page
      .getByRole("img", { name: "ChatGPT", exact: true })
      .evaluate((logo) => logo.decode());
    assert.equal(await page.locator(".composer img, footer").count(), 0);
    const profile = page.getByRole("link", { name: "ChatGPT Settings" });
    assert.equal(
      await profile.getAttribute("href"),
      "https://chatgpt.com/settings",
    );
    await profile.locator("svg").waitFor();
    await prompt.focus();
    assert.equal(
      await prompt.evaluate((input) => getComputedStyle(input).outlineStyle),
      "none",
    );
    assert.equal(
      await page
        .locator(".composer")
        .evaluate((composer) => getComputedStyle(composer).borderColor),
      "rgb(98, 116, 137)",
    );
    assert.equal(
      await page
        .locator(".composer")
        .evaluate((composer) => getComputedStyle(composer).outlineStyle),
      "none",
    );
    const today = (await page.locator("#quote").textContent()).trim();
    const quoteUrl =
      "https://www.seangoedecke.com/what-requirements-dont-you-have/";
    const favicon = page.locator('link[rel="icon"]');
    assert.deepEqual(
      await favicon.evaluate(async (link) => {
        const image = new Image();
        image.src = link.href;
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      }),
      [32, 32],
    );
    const second = await context.newPage();
    await second.addInitScript(() => {
      let hidden = true;
      Object.defineProperty(document, "hidden", { get: () => hidden });
      document.addEventListener(
        "show-fixture-tab",
        () => {
          hidden = false;
          document.dispatchEvent(new Event("visibilitychange"));
        },
        { once: true },
      );
    });
    await second.clock.setFixedTime(new Date(2026, 10, 30, 23, 59, 45));
    await second.goto("chrome://newtab/");
    assert.equal((await second.locator("#quote").textContent()).trim(), today);
    assert.deepEqual(await lineup(second), firstDay);
    const source = second.getByRole("link", { name: today, exact: true });
    assert.equal(await source.getAttribute("href"), quoteUrl);
    await second.route(quoteUrl, (route) =>
      route.fulfill({ body: "Quote source" }),
    );
    await source.press("Enter");
    await second.waitForURL(quoteUrl);
    await second.clock.setFixedTime(new Date(2026, 11, 14, 12));
    await second.goto("chrome://newtab/");
    assert.equal(
      await second
        .getByRole("link", {
          name: "Do androids dream of electric sheep?",
          exact: true,
        })
        .getAttribute("href"),
      "https://www.penguinrandomhouse.com/books/40617/do-androids-dream-of-electric-sheep-by-philip-k-dick/",
    );
    await second.clock.setFixedTime(new Date(2026, 11, 9, 12));
    await second.goto("chrome://newtab/");
    assert.equal(
      await second
        .getByRole("link", {
          name: "An ultraintelligent machine could design even better machines.",
        })
        .getAttribute("href"),
      "https://gwern.net/doc/ai/1966-good.pdf#page=3",
    );
    await second.clock.setFixedTime(new Date(2026, 10, 30, 23, 59, 45));
    await second.goto("chrome://newtab/");
    await second.clock.setFixedTime(new Date(2026, 11, 1, 0, 0, 1));
    assert.deepEqual(await lineup(second), firstDay);
    await second.evaluate(() => {
      document.dispatchEvent(new Event("show-fixture-tab"));
    });
    const restoredDay = await lineup(second);
    await second.close();
    await page.bringToFront();
    await page.clock.runFor(16000);
    assert.notEqual((await page.locator("#quote").textContent()).trim(), today);
    assert.notDeepEqual(await lineup(page), firstDay);
    assert.deepEqual(await lineup(page), restoredDay);
    await page.clock.resume();
    const menu = page.getByRole("button", { name: "Open ChatGPT products" });
    assert.equal(
      await page.getByRole("link", { name: "API Platform" }).count(),
      0,
    );
    assert.equal(
      await page.getByRole("link", { name: "Images", exact: true }).count(),
      0,
    );
    await menu.press("Enter");
    const products = page.getByRole("group", { name: "ChatGPT products" });
    await products.getByRole("link", { name: "Explore GPTs" }).waitFor();
    await products.getByRole("link", { name: "API Platform" }).waitFor();
    await products.getByRole("link", { name: "Images", exact: true }).waitFor();
    assert.equal(await products.getByRole("link").count(), 6);
    assert.equal(await products.locator("a :is(img, svg)").count(), 6);
    const loadedMarks = await products
      .locator("img")
      .evaluateAll(async (marks) =>
        Promise.all(
          marks.map(async (mark) => {
            await mark.decode();
            return mark.naturalWidth;
          }),
        ),
      );
    assert.equal(loadedMarks.length, 3);
    assert.ok(loadedMarks.every((width) => width > 0));
    assert.equal(
      await products.evaluate(
        (panel) =>
          getComputedStyle(panel).gridTemplateColumns.split(" ").length,
      ),
      3,
    );
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement.textContent.trim()),
      "ChatGPT",
    );
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#products").isVisible(), false);
    await page.setViewportSize({ width: 400, height: 500 });
    await menu.click();
    const bounds = await products.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 400);
    await page.mouse.click(1, 480);
    await products.waitFor({ state: "hidden" });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.equal(requests, 0);

    const narrow = await context.newPage();
    await narrow.setViewportSize({ width: 400, height: 500 });
    await narrow.goto("chrome://newtab/");
    const opener = narrow.getByRole("button", {
      name: "Background settings",
      exact: true,
    });
    const panel = narrow.getByRole("group", {
      name: "Background",
      exact: true,
    });
    async function openSettings() {
      await opener.click();
      await panel.waitFor();
    }
    await narrow.locator("#background-panel").evaluate((element) => {
      element.addEventListener(
        "beforetoggle",
        () => {
          element.dataset.fixtureFirstOpen = String(
            !!element.querySelector('[role="tab"][aria-selected="true"]') &&
              !!element.querySelector("#background-type"),
          );
        },
        { once: true },
      );
    });
    await opener.press("Enter");
    await panel.waitFor();
    assert.equal(await panel.getAttribute("data-fixture-first-open"), "true");
    const tab = (name) => panel.getByRole("tab", { name, exact: true });
    await tab("Appearance").press("ArrowRight");
    assert.equal(await tab("Motion").getAttribute("aria-selected"), "true");
    await tab("Motion").press("Home");
    assert.equal(await tab("Appearance").getAttribute("aria-selected"), "true");
    await panel
      .getByRole("button", { name: "Close background settings" })
      .click();
    await panel.waitFor({ state: "hidden" });
    assert.ok(
      await opener.evaluate((button) => button === document.activeElement),
    );
    await openSettings();
    async function section(name) {
      const selector = tab(name);
      if (
        (await selector.isVisible()) &&
        (await selector.getAttribute("aria-selected")) === "false"
      )
        await selector.click();
    }
    const combo = (name) => panel.getByRole("combobox", { name, exact: true });
    async function select(field, label, count = 5) {
      await section(
        ["Animation", "Change lineup"].includes(field)
          ? "Motion"
          : "Appearance",
      );
      await combo(field).click();
      const list = narrow.getByRole("listbox");
      assert.equal(await list.getByRole("option").count(), count);
      await list.getByRole("option", { name: label, exact: true }).click();
      await list.waitFor({ state: "hidden" });
    }
    for (const [field, value] of [
      ["Style", "Logos"],
      ["Background color", "GitHub Sidebar"],
      ["Logo size", "Very large"],
      ["Logo spacing", "Wide"],
      ["Change lineup", "Once a day"],
      ["Animation", "Blink"],
    ]) {
      await section(
        ["Animation", "Change lineup"].includes(field)
          ? "Motion"
          : "Appearance",
      );
      assert.equal((await combo(field).textContent()).trim(), value);
    }
    const pageBackground = () =>
      narrow
        .locator("html")
        .evaluate((root) => getComputedStyle(root).backgroundColor);
    assert.equal(await pageBackground(), "rgb(1, 4, 9)");
    const palette = [
      ["GitHub Sidebar", "rgb(1, 4, 9)"],
      ["Midnight", "rgb(8, 10, 14)"],
      ["Dark slate", "rgb(10, 14, 20)"],
      ["GitHub Editor", "rgb(13, 17, 23)"],
      ["Charcoal", "rgb(22, 27, 34)"],
    ];
    await section("Appearance");
    await combo("Background color").press("Enter");
    const colorList = narrow.getByRole("listbox");
    await colorList.waitFor();
    assert.deepEqual(
      await colorList.getByRole("option").allTextContents(),
      palette.map(([name]) => name),
    );
    await narrow.keyboard.press("Escape");
    await colorList.waitFor({ state: "hidden" });
    for (const [name, color] of palette) {
      await select("Background color", name, 5);
      assert.equal(await pageBackground(), color);
    }
    await section("Motion");
    const speed = panel.getByRole("slider", { name: "Speed" });
    assert.equal(await speed.inputValue(), "50");
    assert.match(
      await speed.getAttribute("aria-valuetext"),
      /between highlights$/,
    );
    assert.ok(await panel.getByLabel("Repeat").isChecked());
    assert.equal(
      await panel.getByLabel("Restart delay (s)").inputValue(),
      "0.35",
    );
    await select("Animation", "Wave", 3);
    await speed.fill("74");
    await select("Logo spacing", "Balanced");
    await checkWave(narrow);
    await narrow.setViewportSize({ width: 1200, height: 760 });
    const rotate = panel.getByRole("switch", { name: "Rotate AI companies" });
    const bigger = panel.getByRole("switch", {
      name: "Use bigger list of companies",
    });
    assert.ok(!(await bigger.isChecked()));
    await section("Motion");
    assert.ok(await rotate.isChecked());
    assert.deepEqual(await expandedResources(narrow), []);
    await select("Change lineup", "Each new tab", 2);
    const thisTabLineup = await lineup(narrow);
    const otherTab = await context.newPage();
    await otherTab.setViewportSize({ width: 1200, height: 760 });
    await otherTab.goto("chrome://newtab/");
    assert.notDeepEqual(await lineup(otherTab), thisTabLineup);
    await otherTab.close();
    await narrow.bringToFront();
    await narrow.setViewportSize({ width: 1250, height: 780 });
    await narrow.setViewportSize({ width: 1200, height: 760 });
    await narrow.waitForFunction(
      (expected) =>
        JSON.stringify(
          [...document.querySelectorAll("a.background-mark")].map((mark) =>
            mark.getAttribute("aria-label"),
          ),
        ) === JSON.stringify(expected),
      thisTabLineup,
    );
    await section("Appearance");
    await bigger.check();
    const newMark = narrow.locator('.background-mark[style*="expanded-logos"]');
    await newMark.first().waitFor();
    const expandedLineup = await lineup(narrow);
    assert.equal(expandedLineup.length, thisTabLineup.length);
    assert.equal(new Set(expandedLineup).size, expandedLineup.length);
    assert.match(
      await newMark
        .first()
        .evaluate((mark) => getComputedStyle(mark).backgroundImage),
      /chrome-extension:\/\/.*\/assets\/expanded-logos-.*\.png/,
    );
    await section("Motion");
    await rotate.uncheck();
    await combo("Change lineup").waitFor({ state: "hidden" });
    assert.equal((await lineup(narrow))[0], "DeepSeek");
    const deepSeek = narrow
      .locator(".artwork")
      .getByRole("link", { name: "DeepSeek", exact: true });
    assert.equal(await deepSeek.getAttribute("href"), "https://deepseek.com/");
    await narrow.setViewportSize({ width: 2500, height: 1650 });
    await select("Logo spacing", "Very close");
    assert.equal(new Set(await lineup(narrow)).size, 60);
    await narrow.setViewportSize({ width: 1200, height: 760 });
    await select("Logo spacing", "Balanced");
    await narrow.reload();
    await newMark.first().waitFor();
    assert.equal((await lineup(narrow))[0], "DeepSeek");
    await openSettings();
    await section("Motion");
    assert.ok(!(await rotate.isChecked()));
    await section("Appearance");
    assert.ok(await bigger.isChecked());
    await bigger.uncheck();
    await newMark.first().waitFor({ state: "hidden" });
    await combo("Style").press("Enter");
    await narrow.getByRole("listbox").waitFor();
    await narrow.keyboard.press("Escape");
    await narrow.getByRole("listbox").waitFor({ state: "hidden" });
    assert.equal(await panel.isVisible(), true);
    // The select restores focus after the listbox unmounts.
    await combo("Style").and(narrow.locator(":focus")).waitFor();
    assert.equal(await combo("Preset").count(), 0);
    const marks = narrow.locator(".background-mark");
    const markWidth = () =>
      marks.first().evaluate((mark) => mark.getBoundingClientRect().width);
    const largeWidth = await markWidth();
    await select("Logo size", "Medium");
    const mediumWidth = await markWidth();
    assert.ok(mediumWidth < largeWidth);
    await select("Logo size", "Tiny");
    assert.ok((await markWidth()) < mediumWidth);
    await select("Logo size", "Medium");
    await select("Logo spacing", "Very close");
    const denseCount = await marks.count();
    await select("Logo spacing", "Very wide");
    assert.ok(
      (await marks.count()) < denseCount,
      "Spacing changes the number of logos",
    );
    assert.equal(
      await marks.evaluateAll((logos) => {
        const foreground = [
          ...document.querySelectorAll("main h1 img, .composer, #quote-source"),
        ].flatMap((element) => [...element.getClientRects()]);
        return logos.some((logo) => {
          const mark = logo.getBoundingClientRect();
          return foreground.some(
            (box) =>
              mark.left < box.right &&
              mark.right > box.left &&
              mark.top < box.bottom &&
              mark.bottom > box.top,
          );
        });
      }),
      false,
      "Placed logos avoid actual foreground content",
    );
    const cycle = () =>
      narrow
        .locator(".logo-highlight")
        .first()
        .evaluate((logo) =>
          Number(logo.getAnimations()[0].effect.getTiming().duration),
        );
    const originalCycle = await cycle();
    await section("Motion");
    const width = panel.getByLabel("Wave width (%)");
    await width.fill("35");
    await width.press("Tab");
    const widerCycle = await cycle();
    assert.ok(widerCycle > originalCycle);
    const delay = panel.getByLabel("Restart delay (s)");
    await delay.fill("3");
    await delay.press("Tab");
    assert.equal(Math.round((await cycle()) - widerCycle), 2650);
    const normalCycle = await cycle();
    await speed.press("Home");
    assert.equal(await speed.inputValue(), "0");
    assert.equal(
      await speed.getAttribute("aria-valuetext"),
      "43.2 s per sweep",
    );
    assert.ok((await cycle()) > normalCycle);
    await speed.press("End");
    assert.equal(await speed.inputValue(), "100");
    assert.equal(
      await speed.getAttribute("aria-valuetext"),
      "0.72 s per sweep",
    );
    assert.ok((await cycle()) < normalCycle);
    await select("Animation", "Blink", 3);
    await panel.getByLabel("Wave width (%)").waitFor({ state: "hidden" });
    await panel.getByLabel("Repeat").uncheck();
    assert.equal(
      await narrow
        .locator(".logo-highlight")
        .first()
        .evaluate(
          (logo) => logo.getAnimations()[0].effect.getTiming().iterations,
        ),
      1,
    );
    await select("Animation", "Still", 3);
    await speed.waitFor({ state: "hidden" });
    assert.ok((await marks.count()) > 0);
    assert.equal(await narrow.locator(".logo-highlight").count(), 0);
    const logo = marks.first();
    const artwork = narrow.locator(".artwork");
    const colorToggle = panel.getByRole("switch", { name: "Color on hover" });
    const linkToggle = panel.getByRole("switch", { name: "Open logo links" });
    const backgroundToggle = narrow.getByRole("button", {
      name: "Background settings",
    });
    await section("Appearance");
    assert.ok(await colorToggle.isChecked());
    assert.ok(await linkToggle.isChecked());
    for (const [color, link] of [
      [true, true],
      [false, true],
      [false, false],
      [true, false],
    ]) {
      await colorToggle.setChecked(color);
      await linkToggle.setChecked(link);
      await narrow.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      assert.equal((await artwork.getByRole("link").count()) > 0, link);
      if (color || link) await logo.hover();
      assert.equal(
        await logo.evaluate(async (mark) => {
          await Promise.all(
            mark.getAnimations().map(({ finished }) => finished),
          );
          return getComputedStyle(mark).filter;
        }),
        color ? "none" : "grayscale(1)",
      );
      await backgroundToggle.click();
    }
    await narrow.reload();
    assert.ok((await artwork.getAttribute("data-color-on-hover")) !== null);
    assert.equal(await artwork.getByRole("link").count(), 0);
    await backgroundToggle.click();
    await linkToggle.check();
    await narrow.keyboard.press("Escape");
    const gemini = artwork.getByRole("link", { name: "Gemini", exact: true });
    const geminiUrl = "https://gemini.google.com/";
    assert.equal(await gemini.getAttribute("href"), geminiUrl);
    assert.equal(await gemini.getAttribute("title"), null);
    const caption = artwork.locator(".background-logo-name");
    await gemini.evaluate((logo) => {
      logo.addEventListener(
        "pointerover",
        () => {
          logo.dataset.fixtureHoverTime = String(performance.now());
        },
        { once: true },
      );
    });
    await gemini.hover();
    assert.equal(await caption.isVisible(), false);
    await caption.waitFor();
    assert.equal(await caption.textContent(), "Gemini");
    assert.ok(
      await gemini.evaluate(
        (logo) =>
          performance.now() - Number(logo.dataset.fixtureHoverTime) >= 500,
      ),
    );
    const captionBox = await caption.boundingBox();
    const logoBox = await gemini.boundingBox();
    assert.ok(
      captionBox && logoBox && captionBox.y >= logoBox.y + logoBox.height,
    );
    await narrow.mouse.move(0, 0);
    await caption.waitFor({ state: "hidden" });
    await context.route(geminiUrl, (route) =>
      route.fulfill({ body: "Gemini" }),
    );
    for (const open of [() => gemini.click(), () => gemini.press("Enter")]) {
      const [destination] = await Promise.all([
        context.waitForEvent("page"),
        open(),
      ]);
      await destination.waitForURL(geminiUrl);
      await destination.close();
    }
    await narrow.bringToFront();
    await backgroundToggle.click();
    await select("Style", "Dotted", 3);
    assert.equal(await pageBackground(), "rgb(22, 27, 34)");
    await colorToggle.waitFor({ state: "hidden" });
    await linkToggle.waitFor({ state: "hidden" });
    await select("Dot spacing", "Wide");
    assert.equal(
      await narrow.locator(".artwork").getAttribute("data-dot-spacing"),
      "sparse",
    );
    await select("Dot contrast", "Very strong");
    assert.equal(
      await narrow.locator(".artwork").getAttribute("data-dot-contrast"),
      "very-strong",
    );
    assert.equal(await marks.count(), 0);
    await select("Style", "Plain", 3);
    assert.equal(await pageBackground(), "rgb(22, 27, 34)");
    await narrow.reload();
    assert.equal(
      await narrow.locator(".artwork").getAttribute("data-background"),
      "plain",
    );
    assert.equal(await pageBackground(), "rgb(22, 27, 34)");
    await narrow.evaluate(() => {
      localStorage.setItem(
        "new-tab-background",
        JSON.stringify({ type: "plain", tone: "ink" }),
      );
    });
    await narrow.reload();
    assert.equal(await pageBackground(), "rgb(8, 10, 14)");
    await narrow.evaluate(() => {
      localStorage.setItem(
        "new-tab-background",
        JSON.stringify({ speed: "slow", mode: "wave", color: "github-dark" }),
      );
    });
    await narrow.reload();
    assert.equal(await pageBackground(), "rgb(13, 17, 23)");
    await openSettings();
    await section("Motion");
    assert.equal(await speed.inputValue(), "67");
    await narrow.evaluate(() => localStorage.removeItem("new-tab-background"));
    await narrow.close();
    await page.bringToFront();

    async function send(text, attachImage) {
      await prompt.fill(text);
      if (attachImage) await page.locator("#images").setInputFiles(sample);
      // Dispatch to the composer directly after the IME check. The fixture
      // grants ChatGPT access and exercises the actual Enter handler.
      const [target] = await Promise.all([
        context.waitForEvent("page", { timeout: 8000 }),
        prompt.dispatchEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          isComposing: false,
        }),
      ]).catch(async (error) => {
        throw new Error(
          `New Tab did not open the fixture. ${await status.textContent()}`,
          {
            cause: error,
          },
        );
      });
      await page
        .getByText("Sent to ChatGPT.", { exact: true })
        .waitFor({ timeout: 12000 })
        .catch(async (error) => {
          console.error(
            "Send state:",
            await status.textContent(),
            "target:",
            target.url(),
            "routed:",
            requests,
            (await target.content()).slice(0, 800),
          );
          throw error;
        });
      const users = target.locator('[data-message-author-role="user"]');
      assert.equal(await users.count(), 1);
      if (text) assert.ok((await users.textContent()).includes(text));
      assert.equal(
        await users.locator("[data-filename], img").count(),
        attachImage ? 1 : 0,
      );
      await target.close();
    }
    await prompt.fill("IME draft");
    await prompt.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    assert.equal(requests, 0);
    await send("Fixture text", false);
    await send("", true);
    await send("Fixture combined", true);
    mode = "blob-preview";
    await send("Fixture image preview", true);

    mode = "sign-in";
    await prompt.fill("Keep my draft");
    await page.locator("#images").setInputFiles(sample);
    const [login] = await Promise.all([
      context.waitForEvent("page"),
      submit.click(),
    ]);
    await status.getByText(/Sign in to ChatGPT/).waitFor();
    const pagesBeforeOpening = context.pages().length;
    await page
      .getByRole("button", { name: "Open ChatGPT", exact: true })
      .click();
    await page.waitForFunction(async () =>
      (await chrome.tabs.query({ active: true })).some(
        (tab) => tab.url === "https://chatgpt.com/auth/login",
      ),
    );
    assert.equal(context.pages().length, pagesBeforeOpening);
    assert.equal(await prompt.inputValue(), "Keep my draft");
    assert.equal(await page.locator("#attachments li").count(), 1);
    await login.close();

    mode = "upload-error";
    const [failed] = await Promise.all([
      context.waitForEvent("page"),
      submit.click(),
    ]);
    await page.getByText(/couldn’t confirm every upload/).waitFor();
    assert.equal(await prompt.inputValue(), "Keep my draft");
    assert.equal(await page.locator("#attachments li").count(), 1);
    assert.equal(
      await failed.locator('[data-message-author-role="user"]').count(),
      0,
    );
    await failed.close();

    mode = "uncertain";
    await page.getByRole("button", { name: "Remove logo48.png" }).click();
    const [unknown] = await Promise.all([
      context.waitForEvent("page"),
      submit.click(),
    ]);
    await status.getByText(/may already have been sent/).waitFor();
    assert.equal(await submit.isEnabled(), false);
    await page.getByRole("button", { name: "Enable retry" }).click();
    assert.equal(await submit.isEnabled(), true);
    await unknown.close();
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const controls = await context.newPage();
    await controls.goto(new URL("/options.html", worker.url()).href);
    await controls
      .getByRole("main")
      .getByRole("link", { name: "Tab switching", exact: true })
      .click();
    const cleanup = controls.getByRole("checkbox", {
      name: "Close other empty New Tabs in this window",
    });
    const otherGroups = controls.getByRole("checkbox", {
      name: "Also close empty New Tabs in other groups",
    });
    await cleanup.waitFor();
    assert.equal(await cleanup.isChecked(), true);
    assert.equal(await otherGroups.isChecked(), false);

    async function emptyTab() {
      const tab = await context.newPage();
      await tab.goto("chrome://newtab/");
      await tab.waitForFunction(() => location.hash === "#empty");
      const id = await tab.evaluate(
        async () => (await chrome.tabs.getCurrent()).id,
      );
      return { tab, id };
    }
    async function open(command) {
      await controls.bringToFront();
      const result = await controls.evaluate(
        (command) =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "run-command",
            command,
          }),
        command,
      );
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    const firstEmpty = await emptyTab();
    const secondEmpty = await emptyTab();
    const grouped = await emptyTab();
    const pinned = await emptyTab();
    const imageDraft = await emptyTab();
    await imageDraft.tab.locator("#images").setInputFiles(sample);
    await worker.evaluate(
      async ({ grouped, pinned }) => {
        await chrome.tabs.group({ tabIds: [grouped] });
        await chrome.tabs.update(pinned, { pinned: true });
      },
      { grouped: grouped.id, pinned: pinned.id },
    );

    await open("open-tab-near");
    async function existingIds() {
      return worker.evaluate(async () =>
        (await chrome.tabs.query({})).map(({ id }) => id),
      );
    }
    const remaining = await existingIds();
    assert.ok(!remaining.includes(firstEmpty.id));
    assert.ok(!remaining.includes(secondEmpty.id));
    assert.ok(remaining.includes(grouped.id));
    assert.ok(remaining.includes(pinned.id));
    assert.ok(remaining.includes(imageDraft.id));
    assert.equal(await prompt.inputValue(), "Keep my draft");

    await controls.bringToFront();
    await otherGroups.click();
    await controls.waitForFunction(async () => {
      const key = "tabSwitchingV1-closeNewTabsInOtherGroups";
      return (await chrome.storage.sync.get(key))[key] === true;
    });
    await open("open-tab-at-end");
    assert.ok(!(await existingIds()).includes(grouped.id));
    assert.equal(await imageDraft.tab.locator("#attachments li").count(), 1);

    // Chrome's own New Tab page and the keyboard/plus-button creation path.
    const nativeEmpty = await context.newPage();
    await nativeEmpty.goto("chrome://new-tab-page/");
    const prior = await emptyTab();
    const closed = nativeEmpty.waitForEvent("close");
    const keepId = await worker.evaluate(
      async () => (await chrome.tabs.create({ active: true })).id,
    );
    await controls.waitForFunction(
      async (id) => (await chrome.tabs.get(id)).status === "complete",
      keepId,
    );
    await controls.waitForFunction(
      async (id) => !(await chrome.tabs.query({})).some((t) => t.id === id),
      prior.id,
    );
    await closed;
    assert.ok((await existingIds()).includes(keepId));
    assert.ok((await existingIds()).includes(pinned.id));
    assert.ok((await existingIds()).includes(imageDraft.id));
    assert.equal(await prompt.inputValue(), "Keep my draft");
    await controls.bringToFront();
    await cleanup.click();
    await controls.waitForFunction(async () => {
      const key = "tabSwitchingV1-closeOtherNewTabs";
      return (await chrome.storage.sync.get(key))[key] === false;
    });
    const kept = await emptyTab();
    await open("open-tab-near");
    assert.ok((await existingIds()).includes(kept.id));
    console.log(
      "PASS New Tab cleanup, cross-group setting, pinned tabs, and text and image drafts",
    );
    const gallery = kept.tab;
    await gallery.setViewportSize({ width: 375, height: 700 });
    await gallery.locator("#nt-choose").click();
    const options = gallery.locator(".nt-option");
    await options.first().waitFor();
    assert.equal(await options.count(), 26);
    const previews = gallery.locator(".nt-scenes .nt-preview");
    assert.equal(await previews.count(), 20);
    assert.equal(
      await previews.evaluateAll(async (nodes) => {
        const sources = nodes.map((node) =>
          getComputedStyle(node).backgroundImage.slice(5, -2),
        );
        await Promise.all(
          sources.map((src) => {
            const image = new Image();
            image.src = src;
            return image.decode();
          }),
        );
        return new Set(sources).size;
      }),
      20,
    );
    assert.ok(
      await gallery
        .locator("#nt-panel")
        .evaluate((node) => node.scrollWidth <= node.clientWidth),
    );
    await gallery.getByRole("button", { name: "Alpine dawn" }).click();
    await gallery.locator('body[data-scene="alpine"] time').waitFor();
    assert.equal(await gallery.locator("#question").count(), 0);
    await gallery.locator("#nt-choose").click();
    await gallery.getByRole("checkbox", { name: "Show clock" }).click();
    await gallery.locator('body[data-scene="alpine"] #nt-choose').waitFor();
    await gallery.locator("time").waitFor({ state: "hidden" });
    assert.equal(
      await gallery
        .locator('.nt-preview[data-scene="dark"]')
        .evaluate((el) => getComputedStyle(el).backgroundImage),
      "none",
    );
    const art = gallery.locator(".nt-art");
    const styles = gallery.locator(".nt-looks button");
    assert.equal(await styles.count(), 10);
    await gallery.getByRole("button", { name: "Snowfall" }).click();
    await gallery.getByRole("checkbox", { name: "Animate" }).click();
    await gallery
      .locator(".nt-art.nt-moving[data-look=snow]")
      .waitFor({ state: "attached", timeout: 3000 });
    await gallery.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await art.evaluate((el) => el.getAnimations({ subtree: true }).length),
      0,
    );
    await gallery.emulateMedia({ reducedMotion: "no-preference" });
    assert.ok(
      (await art.evaluate((el) => el.getAnimations({ subtree: true }).length)) >
        0,
    );
    const quote = gallery.getByRole("combobox", { name: "Quote", exact: true });
    await quote.selectOption("0");
    await gallery
      .locator(".nt-quote a")
      .filter({ hasText: "When in doubt, flail about" })
      .waitFor({ timeout: 2500 });
    assert.equal(await gallery.locator(".nt-quote cite").isVisible(), false);
    assert.equal(
      await gallery.locator(".nt-quote").textContent(),
      "When in doubt, flail about",
    );
    await gallery.getByRole("checkbox", { name: "Show author" }).click();
    assert.equal(
      await gallery.locator(".nt-quote cite").textContent(),
      "Sean Goedecke",
    );
    await quote.selectOption("11");
    assert.equal(
      await gallery.locator(".nt-quote a").textContent(),
      "Elegance and intelligence are anticorrelated",
    );
    assert.equal(
      await gallery.locator(".nt-quote cite").textContent(),
      "Sean Goedecke",
    );
    await quote.selectOption("21");
    assert.equal(
      await gallery.locator(".nt-quote cite").textContent(),
      "I. J. Good",
    );
    const entries = new Set();
    for (let index = 0; index < 25; index++) {
      await quote.selectOption(String(index));
      const link = gallery.locator(".nt-quote a");
      assert.match(await link.getAttribute("href"), /^https:\/\//);
      assert.ok((await gallery.locator(".nt-quote cite").innerText()).trim());
      entries.add((await link.innerText()).trim());
    }
    assert.equal(entries.size, 25);
    await quote.selectOption("1");
    assert.equal(
      await gallery.locator(".nt-quote cite").innerText(),
      "Philip K. Dick",
    );
    const dateToggle = gallery.getByRole("checkbox", {
      name: "Show source date",
    });
    const credit = gallery.locator(".nt-quote cite");
    await dateToggle.click();
    assert.equal(await credit.innerText(), "Philip K. Dick · 1968");
    await gallery.getByRole("checkbox", { name: "Show author" }).click();
    assert.equal(await credit.innerText(), "1968");
    await quote.selectOption("8");
    assert.equal(await credit.innerText(), "Oct 2024");
    await quote.selectOption("23");
    assert.equal(await credit.innerText(), "Mar 2, 2025");
    await dateToggle.click();
    assert.equal(await credit.isVisible(), false);
    await quote.selectOption("0");
    await gallery.getByRole("button", { name: "Amber dunes" }).click();
    assert.equal(await art.getAttribute("data-look"), "original");
    await gallery.getByRole("button", { name: "Alpine dawn" }).click();
    assert.equal(await art.getAttribute("data-look"), "snow");
    assert.equal(await quote.inputValue(), "0");
    await quote.selectOption("Off");
    await gallery
      .locator(".nt-quote")
      .waitFor({ state: "hidden", timeout: 2000 });
    await gallery.getByRole("button", { name: "Reset this scene" }).click();
    assert.equal(await art.getAttribute("data-look"), "original");
    assert.equal(await quote.inputValue(), "Daily");
    await gallery.getByRole("button", { name: "Custom background" }).click();
    await gallery.getByLabel("Local image").setInputFiles(sample);
    await gallery.waitForFunction(() =>
      getComputedStyle(
        document.querySelector(".nt-art"),
        "::before",
      ).backgroundImage.includes("blob:"),
    );
    await gallery.getByLabel("Image fit").selectOption("Fit");
    await gallery.getByLabel("Focal point").selectOption("Top");
    await gallery.getByLabel("Blur", { exact: true }).fill("8");
    await gallery.getByLabel("Text size").selectOption("Large");
    await gallery.getByLabel("Emphasis").selectOption("Italic");
    await gallery.getByRole("checkbox", { name: "Contrast panel" }).click();
    assert.ok(
      await gallery
        .locator("#nt-panel")
        .evaluate((node) => node.scrollWidth <= node.clientWidth),
    );
    await gallery.reload();
    await gallery.waitForFunction(() =>
      getComputedStyle(
        document.querySelector(".nt-art"),
        "::before",
      ).backgroundImage.includes("blob:"),
    );
    const computed = await art.evaluate((node) => {
      const style = getComputedStyle(node, "::before");
      return [style.backgroundSize, style.backgroundPosition, style.filter];
    });
    assert.deepEqual(computed.slice(0, 2), ["contain", "50% 0%"]);
    assert.match(computed[2], /blur\(8px\)/);
    assert.equal(
      await gallery
        .locator('.nt-quote.nt-plate[data-size="Large"][data-weight="Italic"]')
        .count(),
      1,
    );
    await gallery.locator("#nt-choose").click();
    await gallery.getByRole("button", { name: "Remove image" }).click();
    await gallery.waitForFunction(
      () =>
        getComputedStyle(document.querySelector(".nt-art"), "::before")
          .backgroundImage === "none",
    );
    await gallery.keyboard.press("Escape");
    await controls.goto(new URL("/options.html#New%20Tab", worker.url()).href);
    for (const [name, scene] of [
      ["Blank light", "light"],
      ["Blank dark", "dark"],
      ["Just time", "clock"],
    ]) {
      await controls.locator(".nt-option").filter({ hasText: name }).click();
      const fresh = await emptyTab();
      assert.equal(
        await fresh.tab.locator("body").getAttribute("data-scene"),
        scene,
      );
      assert.equal(
        await fresh.tab.locator("time").count(),
        scene === "clock" ? 1 : 0,
      );
      await fresh.tab.close();
    }
    await controls
      .locator(".nt-option")
      .filter({ hasText: "Use Chrome" })
      .click();
    const native = await context.newPage();
    await native.goto("chrome://newtab/", { waitUntil: "commit" });
    await native.waitForURL("chrome://new-tab-page/");
    await native.close();
    await controls.locator(".nt-option").filter({ hasText: "ChatGPT" }).click();
    const restored = await emptyTab();
    await restored.tab.locator("#question").fill("Synthetic unsent draft");
    await restored.tab.locator("#nt-choose").click();
    await restored.tab
      .getByRole("combobox", { name: "Quote", exact: true })
      .selectOption("11");
    assert.equal(
      (await restored.tab.locator("#quote").textContent()).trim(),
      "Elegance and intelligence are anticorrelated",
    );
    await restored.tab.getByRole("checkbox", { name: "Show author" }).click();
    assert.equal(
      await restored.tab.locator("#quote cite").textContent(),
      "Sean Goedecke",
    );
    await restored.tab
      .getByRole("checkbox", { name: "Show source date" })
      .click();
    assert.equal(
      await restored.tab.locator("#quote cite").textContent(),
      "Sean Goedecke · Oct 30, 2026",
    );
    await restored.tab.getByRole("checkbox", { name: "Show author" }).click();
    assert.equal(
      await restored.tab.locator("#quote cite").textContent(),
      "Oct 30, 2026",
    );
    const dateOnly = await emptyTab();
    assert.equal(
      await dateOnly.tab.locator("#quote cite").textContent(),
      "Oct 30, 2026",
    );
    await dateOnly.tab.close();
    await restored.tab.getByRole("button", { name: "Amber dunes" }).click();
    assert.equal(
      await restored.tab.locator("#question").inputValue(),
      "Synthetic unsent draft",
    );
    assert.equal(await imageDraft.tab.locator("#attachments li").count(), 1);
    console.log(
      "PASS New Tab illustrations, narrow layout, plain pages, Chrome handoff, restore and draft safety",
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS New Tab override, local quotes, navigation, IME, text and image sends, and draft recovery",
    );
  } finally {
    await context.close();
    await fs.rm(run, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
