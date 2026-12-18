const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { chromium } = require("playwright");

const command = "copy-page-markdown";
const primary = "https://primary.example.test/page?version=2";
const secondary = "https://secondary.example.test/another";
const restricted = "https://restricted.example.test/another";
const begin = "<!-- BEGIN WEB PAGE -->";
const end = "<!-- END WEB PAGE -->";

function fixture(url) {
  const first = url === primary;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    ${first ? '<title>Primary page</title><base href="/resource/">' : ""}
    <meta name="description" content="Fixture &amp; example">
    <meta name="author" content="Example Author">
    <link rel="canonical" href="/canonical">
    <meta property="article:published_time" content="2026-12-08">
    </head><body>
    <nav>Whole-page header</nav>
    <main><h1>${first ? "Main heading" : "Second heading"}</h1>
      <p>Some <strong>important</strong> text with a <a href="details">relative link</a>.</p>
      <table><tr><td>Header | Pipe</td><td>Column Two</td></tr><tr><td>Row One</td><td>Value</td></tr></table>
      <pre><code class="language-ts">const x = 7;</code></pre>
      <a href="javascript:alert(0)">Unsafe URL</a>
      <img alt="Example chart" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
      <p hidden>Hidden fixture text</p>
      <div style="height:2000px"></div><p>Below the fold</p></main>
    <footer>Whole-page footer</footer>
    <input type="password" value="Fake fixture password">
    <textarea aria-label="Paste test">Omitted draft text</textarea>
    <iframe srcdoc="&lt;p&gt;Iframe fixture text&lt;/p&gt;"></iframe>
    <script>
      const scriptFixtureText = 'Script fixture text';
      document.addEventListener('paste', (event) => {
        window.pasted = event.clipboardData.getData('text/plain');
        event.preventDefault();
      });
    </script></body></html>`;
}

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-page-markdown-"));
  let context;
  try {
    const extension = path.join(root, "extension");
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    const manifestFile = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
    assert.ok(manifest.commands[`clipboard-${command}`]);
    assert.ok(manifest.permissions.includes("activeTab"));
    assert.ok(!manifest.host_permissions?.length);
    // Simulate a grant to one background site's origin in this disposable copy.
    // The primary and restricted origins still require a real toolbar gesture.
    manifest.host_permissions = ["https://secondary.example.test/*"];
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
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
    await context.route("https://*.example.test/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: fixture(route.request().url()),
      }),
    );
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const extensionId = new URL(worker.url()).hostname;
    const extensionUrl = `chrome-extension://${extensionId}`;
    const source = context.pages()[0];
    await source.goto(primary);
    const second = await context.newPage();
    await second.goto(secondary);
    const blocked = await context.newPage();
    await blocked.goto(restricted);
    const popup = await context.newPage();
    await popup.goto(extensionUrl + "/popup.html");
    await popup
      .getByRole("button", { name: "Command palette", exact: true })
      .click();
    await popup
      .getByRole("combobox", { name: "Search Browser Mods" })
      .fill("page markdown");
    await popup
      .getByRole("option", { name: /Copy page as Markdown/ })
      .waitFor();
    const options = await context.newPage();
    await options.goto(
      extensionUrl + "/options.html#Site%20access%7Cpage-markdown-access",
    );
    await options
      .getByRole("button", { name: "Allow multi-tab Markdown copy" })
      .waitFor();
    if (process.env.MODS_PAGE_MARKDOWN_SCREENSHOT) {
      await options.screenshot({
        path: process.env.MODS_PAGE_MARKDOWN_SCREENSHOT,
      });
      await options.setViewportSize({ width: 440, height: 800 });
      await options.screenshot({
        path: process.env.MODS_PAGE_MARKDOWN_SCREENSHOT.replace(
          /\.png$/,
          "-narrow.png",
        ),
      });
    }

    const run = (page = popup) =>
      page.evaluate(
        (command) =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "run-command",
            command,
          }),
        command,
      );
    async function clipboard() {
      await source.evaluate(() => {
        window.pasted = undefined;
      });
      await source
        .getByRole("textbox", { name: "Paste test" })
        .press("Control+V");
      await source.waitForFunction(() => typeof window.pasted === "string");
      return source.evaluate(() => window.pasted);
    }
    const select = (...urls) =>
      worker.evaluate(async (urls) => {
        const tabs = await chrome.tabs.query({ currentWindow: true });
        const indices = urls.map(
          (url) => tabs.find((tab) => tab.url === url).index,
        );
        await chrome.tabs.highlight({
          windowId: tabs[0].windowId,
          tabs: indices,
        });
      }, urls);
    await select(primary);
    assert.equal((await run()).code, "page_markdown_access");
    const cdp = await context.browser().newBrowserCDPSession();
    const { targetInfos } = await cdp.send("Target.getTargets", {
      filter: [{ type: "tab" }],
    });
    const target = targetInfos.find(({ url }) => url === primary);
    assert.ok(target);
    await cdp.send("Extensions.triggerAction", {
      id: extensionId,
      targetId: target.targetId,
    });
    await source.bringToFront();
    const started = performance.now();
    assert.deepEqual(await run(), { ok: true });
    const singleMs = performance.now() - started;
    const single = await clipboard();
    assert.ok(single.startsWith(`\n\n${begin}\n\n# Primary page\n`));
    assert.ok(single.endsWith(`${end}\n\n`));
    assert.ok(single.includes(`## Source URL\n\n<${primary}>`));
    assert.ok(single.includes("- **Author:** Example Author"));
    assert.ok(
      single.includes(
        "- **Canonical URL:** <https://primary.example.test/canonical>",
      ),
    );
    assert.ok(single.includes("\n## Main heading\n"));
    assert.ok(
      single.includes(
        "[relative link](https://primary.example.test/resource/details)",
      ),
    );
    assert.ok(single.includes("| Header \\| Pipe | Column Two |"));
    assert.ok(single.includes("```ts\nconst x = 7;"));
    for (const text of ["Below the fold", "Example chart"])
      assert.ok(single.includes(text), text);
    assert.doesNotMatch(
      single,
      /Fake fixture password|Omitted draft text|Hidden fixture text|Script fixture text|Iframe fixture text|javascript:/,
    );
    assert.doesNotMatch(single, /Whole-page (header|footer)/);
    await source.evaluate(() => {
      document.querySelector("nav").textContent = "New content";
      document.documentElement.style.filter = "brightness(100%)";
    });
    await source.setViewportSize({ width: 320, height: 180 });
    const notice = source.locator('[data-browser-mods-notice="Page copied"]');
    await notice.waitFor();
    await notice.hover();
    const bounds = await notice.boundingBox();
    assert.ok(
      bounds.y >= 0 &&
        bounds.y + bounds.height <= 180 &&
        bounds.x >= 0 &&
        bounds.x + bounds.width <= 320,
      JSON.stringify(bounds),
    );
    if (process.env.MODS_NOTICE_SCREENSHOT)
      await source.screenshot({ path: process.env.MODS_NOTICE_SCREENSHOT });
    const session = await context.newCDPSession(source);
    async function clickAction(name) {
      const { root } = await session.send("DOM.getDocument", {
        depth: -1,
        pierce: true,
      });
      function find(node) {
        if (
          node.localName === "button" &&
          node.children?.[0]?.nodeValue === name
        )
          return node;
        return [...(node.children ?? []), ...(node.shadowRoots ?? [])]
          .map(find)
          .find(Boolean);
      }
      const node = find(root);
      assert.ok(node, name);
      await session.send("DOM.scrollIntoViewIfNeeded", { nodeId: node.nodeId });
      const { model } = await session.send("DOM.getBoxModel", {
        nodeId: node.nodeId,
      });
      const b = model.content;
      await source.mouse.click((b[0] + b[4]) / 2, (b[1] + b[5]) / 2);
      await source.waitForTimeout(120);
      return clipboard();
    }
    const full = await clickAction("Copy full page");
    assert.match(full, /Whole-page header/);
    assert.match(full, /Whole-page footer/);
    assert.doesNotMatch(full, /New content/);
    const plain = await clickAction("Copy plain text");
    assert.match(plain, /Some important text/);
    assert.doesNotMatch(plain, /BEGIN WEB PAGE|Whole-page header|\*\*/);
    assert.match(await clickAction("Copy clean Markdown"), /BEGIN WEB PAGE/);
    await source.setViewportSize({ width: 1100, height: 800 });
    assert.equal(await run(options), undefined);

    await select(primary, secondary);
    const batchStart = performance.now();
    assert.deepEqual(await run(), { ok: true });
    const batchMs = performance.now() - batchStart;
    const multiple = await clipboard();
    assert.equal(multiple.split(begin).length, 3);
    assert.equal(multiple.split(end).length, 3);
    assert.ok(multiple.indexOf(primary) < multiple.indexOf(secondary));
    assert.ok(
      multiple.includes(`# Second heading\n\n## Source URL\n\n<${secondary}>`),
    );
    await select(primary, restricted);
    assert.equal((await run()).code, "page_markdown_multiple_access");
    assert.equal(await clipboard(), multiple);

    await select(primary);
    await source.evaluate(() => {
      document.body.innerHTML =
        '<textarea aria-label="Paste test"></textarea><div class="sidebar">Sidebar promotions</div><div class="article-content"><h1>Feature story</h1>' +
        "<p>In this feature, the first paragraph runs for several sentences, with punctuation, details and narrative to help readers understand the subject. The next paragraph will provide more context, with additional examples.</p>".repeat(
          6,
        ) +
        '</div><div class="related">Related stories</div>';
    });
    assert.deepEqual(await run(), { ok: true });
    const article = await clipboard();
    assert.match(article, /first paragraph/);
    assert.doesNotMatch(article, /Sidebar promotions|Related stories/);
    await second.evaluate(() => {
      document.querySelector("main").textContent = "x".repeat(4_000_001);
    });
    await select(primary, secondary);
    assert.equal((await run()).code, "page_markdown_limit");
    assert.equal(await clipboard(), article);
    console.log(
      `Page Markdown copied one tab in ${Math.round(singleMs)} ms and two tabs in ${Math.round(batchMs)} ms. Selection order, boundaries, access and size checks passed.`,
    );
  } finally {
    await context?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
