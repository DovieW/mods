const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

async function waitFor(task, message) {
  const until = Date.now() + 9_000;
  while (Date.now() < until) {
    try {
      if (await task()) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw Error(message);
}

async function clickNotice(page, label) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    const node = nodes.find(
      (value) => value.name?.value === label && value.role?.value === "button",
    );
    assert(node?.backendDOMNodeId, `Missing notice button ${label}`);
    const { object } = await cdp.send("DOM.resolveNode", {
      backendNodeId: node.backendDOMNodeId,
    });
    const { result } = await cdp.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration:
        "function () { return this.getBoundingClientRect().toJSON(); }",
      returnByValue: true,
    });
    const { x, y, height, width } = result.value;
    await page.mouse.click(x + width / 2, y + height / 2);
  } finally {
    await cdp.detach();
  }
}

(async () => {
  const temporary = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-page-observers-"),
  );
  const extension = path.join(temporary, "extension");
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (request.url.startsWith("/watch?"))
      return response.end(`<title>YouTube autoplay fixture</title><canvas width=64 height=64></canvas>
        <div class="html5-video-player"><video muted playsinline></video><button class="ytp-play-button">Play</button></div>
        <script>
          const canvas = document.querySelector("canvas");
          document.addEventListener("play",()=>document.body.dataset.started="yes",true);
          const video = document.querySelector("video");
          const context = canvas.getContext("2d");
          context.fillRect(0,0,64,64);
          video.srcObject = canvas.captureStream(8);
          document.querySelector("button").onclick = () => video.play();
          function start() {
            context.fillRect(0,0,32,32);
            video.play().then(() => document.body.dataset.outcome="playing", (error) => {
              document.body.dataset.outcome=error.name;
              if (location.search.includes("one-shot")) video.remove();
            });
            document.body.dataset.attempted = "yes";
          }
          if (location.search.includes("one-shot")) start();
          else if (location.search.includes("instant-pause")) {
            start();
            video.pause();
          } else window.setTimeout(start, 120);
        </script>`);
    response.end(
      "<title>Page observer fixture</title><p>Disposable fixture</p>",
    );
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    const manifest = path.join(extension, "manifest.json");
    const metadata = JSON.parse(await fs.readFile(manifest, "utf8"));
    metadata.host_permissions = ["http://*/*", "https://*/*"];
    await fs.writeFile(manifest, JSON.stringify(metadata));

    context = await chromium.launchPersistentContext(
      path.join(temporary, "profile"),
      {
        channel: "chromium",
        headless: true,
        viewport: { width: 1280, height: 900 },
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
          "--enable-blink-features=WebMCP,ModelContext",
          "--enable-features=WebMCP,ModelContext,AllowDevtoolsConnectedDiscard",
          "--autoplay-policy=no-user-gesture-required",
        ],
      },
    );
    context.setDefaultTimeout(9000);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const origin = `chrome-extension://${new URL(worker.url()).host}`;
    const settings = await context.newPage();
    async function set(page, name, script, enabled = true) {
      await settings.goto(origin + "/options.html#" + encodeURIComponent(page));
      if (page === "Media controls") {
        await settings
          .getByRole("combobox", { name: "YouTube autoplay" })
          .click();
        await settings.getByRole("option", { name }).click();
      } else await settings.getByRole("checkbox", { name }).click();
      await waitFor(
        async () =>
          settings.evaluate(
            async ({ script, enabled }) => {
              const installed =
                await chrome.scripting.getRegisteredContentScripts();
              return installed.some(({ id }) => id === script) === enabled;
            },
            { script, enabled },
          ),
        `Could not update ${script}`,
      );
    }
    await set(
      "Media controls",
      "Block background autoplay",
      "browser-mods-youtube-autoplay-0",
    );
    await set(
      "Performance",
      "Show performance alerts on slow pages",
      "browser-mods-page-performance-0",
    );
    await set(
      "WebMCP inspector",
      "Show a notice when a page offers WebMCP tools",
      "browser-mods-webmcp-0",
    );

    const watch = base + "/watch";
    const sites = await settings.evaluate(() =>
      chrome.scripting.getRegisteredContentScripts({
        ids: ["browser-mods-youtube-autoplay-0"],
      }),
    );
    assert.deepEqual(sites[0].matches.sort(), [
      "https://m.youtube.com/*",
      "https://www.youtube.com/*",
    ]);
    // Redirect only this isolated registration to a local playback fixture.
    await settings.evaluate(() =>
      chrome.scripting.updateContentScripts([
        {
          id: "browser-mods-youtube-autoplay-1",
          matches: ["http://127.0.0.1/*"],
        },
        {
          id: "browser-mods-youtube-autoplay-0",
          matches: ["http://127.0.0.1/*"],
        },
      ]),
    );
    const active = await context.newPage();
    await active.goto(watch + "?v=foreground");
    await active.waitForFunction(() => !document.querySelector("video").paused);
    async function hiddenWatch(id) {
      await active.bringToFront();
      const next = context.waitForEvent("page", {
        predicate: (page) => page !== active,
      });
      const tab = await settings.evaluate(() =>
        chrome.tabs.create({ url: "about:blank", active: false }),
      );
      const page = await next;
      const devtools = await context.newCDPSession(page);
      await devtools.send("Emulation.setFocusEmulationEnabled", {
        enabled: false,
      });
      await settings.evaluate(
        ({ id, url }) => chrome.tabs.update(id, { url }),
        {
          id: tab.id,
          url: watch + "?v=" + id,
        },
      );
      await page.waitForURL(watch + "?v=" + id);
      // DOM polling comes from DevTools because hidden-tab rAF can be paused.
      await waitFor(
        () =>
          page.evaluate(
            () =>
              document.body.dataset.attempted === "yes" &&
              document.querySelector("video").paused,
          ),
        "Background playback was not held",
      ).catch(async (error) => {
        const data = await page.evaluate(() => ({
          attempted: document.body.dataset.attempted,
          hidden: document.hidden,
          paused: document.querySelector("video")?.paused,
          ready: document.querySelector("video")?.readyState,
        }));
        throw Error(JSON.stringify(data), { cause: error });
      });
      assert.equal(
        await settings.evaluate(
          async (id) => (await chrome.tabs.get(id)).active,
          tab.id,
        ),
        false,
      );
      return page;
    }
    const early = await hiddenWatch("early");
    await early.bringToFront();
    await early.waitForFunction(() => !document.querySelector("video").paused);
    await early.waitForFunction(() => document.body.dataset.outcome);
    assert.equal(
      await early.locator("body").getAttribute("data-outcome"),
      "playing",
    );
    const cancelled = await hiddenWatch("cancel");
    await cancelled.evaluate(() => document.querySelector("video").pause());
    await cancelled.bringToFront();
    await cancelled.waitForFunction(() => document.body.dataset.outcome);
    assert.equal(
      await cancelled.locator("body").getAttribute("data-outcome"),
      "AbortError",
    );
    assert.equal(
      await cancelled.locator("body").getAttribute("data-started"),
      null,
    );
    const replaced = await hiddenWatch("replaced");
    await replaced.evaluate(() => {
      const player = document.querySelector("video");
      const source = document.querySelector("canvas");
      player.srcObject = source.captureStream(8);
      // A captured canvas only emits a frame after its pixels change.
      source.getContext("2d").clearRect(0, 0, 64, 64);
      void player.play().then(
        () => (document.body.dataset.replacement = "playing"),
        (error) => (document.body.dataset.replacement = error.name),
      );
    });
    await replaced.bringToFront();
    await replaced.evaluate(() => {
      document.querySelector("canvas").getContext("2d").fillRect(0, 0, 32, 32);
    });
    await replaced.waitForFunction(() => document.body.dataset.replacement);
    assert.equal(
      await replaced.locator("body").getAttribute("data-outcome"),
      "AbortError",
    );
    assert.equal(
      await replaced.locator("body").getAttribute("data-replacement"),
      "playing",
    );
    const changed = await hiddenWatch("changed");
    await changed.evaluate(() => {
      history.pushState(null, "", "?v=replaced");
      document.dispatchEvent(new Event("yt-navigate-finish"));
    });
    await changed.bringToFront();
    await changed.waitForFunction(() => document.body.dataset.outcome);
    assert.equal(
      await changed.locator("body").getAttribute("data-outcome"),
      "AbortError",
    );
    assert.equal(
      await changed.locator("body").getAttribute("data-started"),
      null,
    );
    const late = await hiddenWatch("late");
    await waitFor(
      () => late.evaluate(() => performance.now() > 3100),
      "Three-second window did not elapse",
    );
    await late.bringToFront();
    assert(await late.locator("video").evaluate((node) => node.paused));
    await late.waitForFunction(() => document.body.dataset.outcome);
    assert.equal(
      await late.locator("body").getAttribute("data-outcome"),
      "NotAllowedError",
    );
    await late.getByRole("button", { name: "Play" }).click();
    await late.waitForFunction(() => !document.querySelector("video").paused);

    await settings.bringToFront();
    await settings.goto(origin + "/options.html#Media%20controls");
    const seconds = settings.getByRole("spinbutton", {
      name: "Grace period (seconds)",
    });
    await seconds.fill("0");
    await seconds.press("Enter");
    const readPolicy = () =>
      worker.evaluate(
        async () =>
          (await chrome.storage.local.get("mods.youtubeAutoplay.policy"))[
            "mods.youtubeAutoplay.policy"
          ],
      );
    await waitFor(
      async () => (await readPolicy())?.seconds === 0,
      "Zero grace not saved",
    );
    if (process.env.MODS_YT_BACKGROUND_SCREENSHOT)
      await settings.screenshot({
        path: process.env.MODS_YT_BACKGROUND_SCREENSHOT,
      });
    // A player may give up as soon as the very first play() promise rejects.
    // A later play() on the old video will not repair the foreground start.
    const foregroundTab = context.waitForEvent("page");
    await settings.evaluate(
      (url) => chrome.tabs.create({ url, active: true }),
      watch + "?v=one-shot",
    );
    const immediate = await foregroundTab;
    await immediate.waitForURL(watch + "?v=one-shot");
    await immediate.waitForFunction(() => document.body.dataset.outcome);
    assert.equal(
      await immediate.locator("body").getAttribute("data-outcome"),
      "playing",
      "The foreground player's original play() must succeed with zero background grace",
    );
    // Navigating within the active tab doesn't consume background grace.
    const inPlace = await immediate.evaluate(async () => {
      const video = document.querySelector("video");
      video.pause();
      history.pushState(null, "", "/");
      document.dispatchEvent(new Event("yt-navigate-finish"));
      history.pushState(null, "", "/watch?v=other");
      document.dispatchEvent(new Event("yt-navigate-finish"));
      await video.play();
      return !video.paused;
    });
    assert(inPlace);
    await settings.bringToFront();
    assert(await immediate.locator("video").evaluate((v) => !v.paused));
    await immediate.bringToFront();
    await immediate.goto(watch + "?v=instant-pause");
    await immediate.waitForFunction(() => document.body.dataset.outcome);
    assert.equal(
      await immediate.locator("body").getAttribute("data-outcome"),
      "AbortError",
    );
    assert(await immediate.locator("video").evaluate((v) => v.paused));
    await immediate.close();
    const zero = await hiddenWatch("zero");
    await zero.bringToFront();
    await zero.waitForTimeout(220);
    assert(await zero.locator("video").evaluate((v) => v.paused));
    await settings.bringToFront();
    await set(
      "Media controls",
      "Block all autoplay",
      "browser-mods-youtube-autoplay-0",
    );
    await waitFor(async () => (await readPolicy())?.all, "All mode not saved");
    if (process.env.MODS_YT_SCREENSHOT)
      await settings.screenshot({ path: process.env.MODS_YT_SCREENSHOT });
    await active.bringToFront();
    await settings.evaluate(() => {
      window.muteEvents = [];
      chrome.tabs.onUpdated.addListener((id, change, tab) => {
        if (tab.url?.includes("?v=blocked") && change.mutedInfo)
          window.muteEvents.push(change.mutedInfo.muted);
      });
    });
    await active.goto(watch + "?v=one-shot");
    await active.waitForFunction(() => document.body.dataset.outcome);
    assert.equal(
      await active.locator("body").getAttribute("data-outcome"),
      "NotAllowedError",
    );
    assert.equal(
      await active.locator("body").getAttribute("data-started"),
      null,
    );
    await active.goto(watch + "?v=blocked");
    await active.waitForFunction(() => document.body.dataset.attempted);
    await waitFor(
      () =>
        settings.evaluate(
          () =>
            window.muteEvents.includes(true) &&
            window.muteEvents.at(-1) === false,
        ),
      "Missing temporary mute or restore",
    );
    assert(await active.locator("video").evaluate((v) => v.paused));
    assert.equal(
      await active.locator("body").getAttribute("data-started"),
      null,
    );
    await active.getByRole("button", { name: "Play" }).click();
    await active.waitForFunction(() => !document.querySelector("video").paused);
    await active.evaluate(() => {
      history.pushState(null, "", "?v=next");
      document.dispatchEvent(new Event("yt-navigate-finish"));
      const video = document.querySelector("video");
      video.pause();
      void video.play().catch(() => {});
    });
    await active.waitForTimeout(220);
    assert(await active.locator("video").evaluate((v) => v.paused));
    const blockedId = await settings.evaluate(
      async () =>
        (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id,
    );
    await waitFor(
      () =>
        settings.evaluate(
          async (id) => !(await chrome.tabs.get(id)).mutedInfo.muted,
          blockedId,
        ),
      "Previous pause still holds the tab mute",
    );
    await settings.evaluate(
      (id) => chrome.tabs.update(id, { muted: true }),
      blockedId,
    );
    await active.goto(watch + "?v=already-muted");
    await active.waitForFunction(() => document.body.dataset.attempted);
    await active.waitForTimeout(500);
    assert(
      await settings.evaluate(
        async (id) => (await chrome.tabs.get(id)).mutedInfo.muted,
        blockedId,
      ),
    );
    await settings.evaluate(
      (id) => chrome.tabs.update(id, { muted: false }),
      blockedId,
    );
    const meeting = await context.newPage();
    await meeting.goto(origin + "/meeting.html");
    await meeting.bringToFront();
    await meeting.getByRole("button", { name: "Open in sidebar" }).click();
    await waitFor(async () => {
      const panels = await worker.evaluate(() =>
        chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }),
      );
      return panels.some(
        ({ documentUrl }) =>
          documentUrl === origin + "/assistant.html?view=meeting",
      );
    }, "Chrome did not open the Meeting notes side panel.");
    const toggle = () =>
      settings.evaluate(() =>
        chrome.runtime.sendMessage({
          target: "background",
          type: "run-command",
          command: "toggle-side-panel",
        }),
      );
    const panels = () =>
      worker.evaluate(() =>
        chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }),
      );
    await meeting.waitForTimeout(450);
    assert.deepEqual(await toggle(), { ok: true });
    await waitFor(
      async () => !(await panels()).length,
      "Did not close side panel",
    );
    await meeting.close();

    const fixture = await context.newPage();
    await fixture.goto(base + "/tools");
    const webNotice = fixture.locator(
      '[data-browser-mods-notice="WebMCP tools available"]',
    );
    async function addWebmcpTool(page) {
      await page.evaluate(() => {
        if (typeof document.modelContext?.getTools !== "function")
          throw Error("Native WebMCP flag is unavailable");
        document.modelContext.registerTool({
          name: "fixture_tool",
          description: "Read one fixture value",
          inputSchema: {
            type: "object",
            properties: { count: { type: "number" } },
          },
          execute() {
            throw Error("The inspector must not execute the tool");
          },
        });
      });
    }
    await addWebmcpTool(fixture);
    await webNotice.waitFor();
    const shots = process.env.MODS_ROADMAP_SCREENSHOTS;
    if (shots) {
      await fs.mkdir(shots, { recursive: true });
      await fixture.screenshot({ path: path.join(shots, "webmcp-notice.png") });
    }
    const toolsPanel = await context.newCDPSession(fixture);
    await clickNotice(fixture, "Show details");
    await waitFor(async () => {
      const { targetInfos } = await toolsPanel.send("Target.getTargets");
      return targetInfos.some(
        ({ url }) => url === origin + "/assistant.html?view=webmcp",
      );
    }, "Chrome did not open the WebMCP side panel.");
    await webNotice.waitFor({ state: "detached" });
    await toolsPanel.detach();
    await fixture.reload();
    await addWebmcpTool(fixture);
    await webNotice.waitFor();
    await clickNotice(fixture, "Never show again");
    await webNotice.waitFor({ state: "detached" });
    await fixture.reload();
    await addWebmcpTool(fixture);
    assert.equal(await webNotice.count(), 0);

    const perfNotice = fixture.locator(
      '[data-browser-mods-notice="This tab is slow"]',
    );
    async function longTask(page) {
      await page.evaluate(() => {
        setTimeout(() => {
          const start = performance.now();
          while (performance.now() - start < 500) {
            /* deterministic long task */
          }
        }, 30);
      });
    }
    await longTask(fixture);
    await perfNotice.waitFor();
    if (shots)
      await fixture.screenshot({
        path: path.join(shots, "performance-notice.png"),
      });
    const dashboard = context.waitForEvent("page");
    await clickNotice(fixture, "View details");
    await (await dashboard).waitForURL(origin + "/performance.html");

    await set(
      "WebMCP inspector",
      "Show a notice when a page offers WebMCP tools",
      "browser-mods-webmcp-0",
      false,
    );
    const toUnload = await context.newPage();
    await toUnload.goto(base + "/unload");
    await toUnload.bringToFront();
    await longTask(toUnload);
    await toUnload
      .locator('[data-browser-mods-notice="This tab is slow"]')
      .waitFor();
    const reviewPage = context.waitForEvent("page");
    await clickNotice(toUnload, "Review tab to discard");
    const review = await reviewPage;
    await review.waitForURL(
      /options\.html\?sourceTab=\d+#Tab%20Discarder%7Cslow-tab/,
    );
    await review.getByRole("heading", { name: "Tab Discarder" }).waitFor();
    const discard = review.getByRole("button", {
      name: "Discard selected (1)",
      exact: true,
    });
    await discard.waitFor();
    assert.equal(await discard.isEnabled(), true);
    await set(
      "Performance",
      "Show performance alerts on slow pages",
      "browser-mods-page-performance-0",
      false,
    );
    await set(
      "Media controls",
      "Allow autoplay",
      "browser-mods-youtube-autoplay-0",
      false,
    );
    assert.equal(await perfNotice.count(), 0);
    console.log(
      "YouTube foreground/early/late playback, WebMCP availability and suppression, and actionable performance alerts passed.",
    );
  } finally {
    await context?.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporary, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
