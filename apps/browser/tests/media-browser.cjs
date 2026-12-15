// Verify post-grant media behavior using a temporary extension copy with access
// only to a local fixture. Production keeps all host permissions optional.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
(async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "simple-shortcuts-media-"),
  );
  const fixture = path.join(root, "extension");
  await fs.mkdir(fixture);
  await fs.cp(
    process.env.SHORTCUTS_TEST_EXTENSION ||
      path.resolve(__dirname, "..", ".output", "chrome-mv3"),
    fixture,
    { recursive: true },
  );
  const manifest = JSON.parse(
    await fs.readFile(path.join(fixture, "manifest.json"), "utf8"),
  );
  manifest.host_permissions = ["http://*/*", "https://*/*"];
  await fs.writeFile(
    path.join(fixture, "manifest.json"),
    JSON.stringify(manifest),
  );
  const wav = Buffer.alloc(44 + 16000);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(16000, 40);
  for (let i = 0; i < 8000; i++)
    wav.writeInt16LE(
      Math.round(Math.sin((i * 2 * Math.PI * 440) / 8000) * 3000),
      44 + i * 2,
    );
  const server = http.createServer((request, response) => {
    if (request.url === "/audio.wav") {
      response.writeHead(200, { "Content-Type": "audio/wav" });
      response.end(wav);
    } else if (request.url === "/frame") {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(
        '<audio id="frameAudio" src="/audio.wav" autoplay loop></audio>',
      );
    } else {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(
        `<title>Audio fixture</title><audio id="audio" src="/audio.wav" autoplay loop></audio><iframe src="/frame"></iframe><div id="shadow"></div><script>const root=document.getElementById('shadow').attachShadow({mode:'open'});const media=document.createElement('audio');media.src='/audio.wav';media.autoplay=true;media.loop=true;root.append(media);</script>`,
      );
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let context;
  try {
    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        viewport: null,
        headless: true,
        args: [
          `--disable-extensions-except=${fixture}`,
          `--load-extension=${fixture}`,
          "--autoplay-policy=no-user-gesture-required",
          "--enable-features=AllowDevtoolsConnectedDiscard",
        ],
      },
    );
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const page = context.pages()[0];
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(
      () =>
        !document.querySelector("audio").paused &&
        !document.getElementById("shadow").shadowRoot.querySelector("audio")
          .paused,
    );
    await page
      .frames()[1]
      .waitForFunction(() => !document.querySelector("audio").paused);
    const id = worker.url().split("/")[2];
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/legacy.html`);
    await page.bringToFront();
    const result = await popup.evaluate(() =>
      chrome.runtime.sendMessage({
        target: "background",
        type: "run-command",
        command: "pause-all-tabs",
      }),
    );
    assert.equal(result.ok, true);
    assert.equal(
      await page.evaluate(() => document.querySelector("audio").paused),
      true,
    );
    assert.equal(
      await page.evaluate(
        () =>
          document.getElementById("shadow").shadowRoot.querySelector("audio")
            .paused,
      ),
      true,
    );
    assert.equal(
      await page
        .frames()[1]
        .evaluate(() => document.querySelector("audio").paused),
      true,
    );
    console.log("PASS real media pause in page, iframe, and open shadow root");
    await page.evaluate(() => document.querySelector("audio").play());
    await page.waitForFunction(() => !document.querySelector("audio").paused);
    await popup.bringToFront();
    const mediaTab = await worker.evaluate(async () =>
      (await chrome.tabs.query({})).find(
        (tab) => tab.title === "Audio fixture",
      ),
    );
    await worker.evaluate(
      (id) => chrome.tabs.update(id, { muted: true }),
      mediaTab.id,
    );
    await popup.getByRole("button", { name: /Unmute Audio fixture/ }).waitFor();
    await popup.getByRole("button", { name: /Unmute Audio fixture/ }).click();
    for (let i = 0; i < 100; i++) {
      const tab = await worker.evaluate(
        (id) => chrome.tabs.get(id),
        mediaTab.id,
      );
      if (!tab.mutedInfo.muted) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const tab = await worker.evaluate((id) => chrome.tabs.get(id), mediaTab.id);
    assert.equal(tab.mutedInfo.muted, false);
    console.log("PASS real muted-tab listing, live updates, and unmute action");
    await worker.evaluate(() =>
      chrome.storage.sync.set({ "mods.ui.v1.popupItems": ["media-controls"] }),
    );
    await worker.evaluate(
      (id) => chrome.tabs.update(id, { muted: true }),
      mediaTab.id,
    );
    const toolbar = await context.newPage();
    await page.bringToFront();
    await toolbar.goto(`chrome-extension://${id}/popup.html`);
    await toolbar.getByRole("button", { name: "Pause Audio fixture" }).click();
    await page.waitForFunction(() => document.querySelector("audio").paused);
    console.log("PASS a muted playing tab can be paused from the toolbar");
    const settings = await context.newPage();
    await settings.goto(
      `chrome-extension://${id}/options.html#Media%20controls`,
    );
    const muted = (tabId) =>
      worker.evaluate(async (tabId) => {
        const tab = await chrome.tabs.get(tabId);
        return tab.mutedInfo.muted;
      }, tabId);
    const fixtures = await worker.evaluate(async (id) => {
      await chrome.tabs.update(id, { muted: false });
      const other = await chrome.windows.create({
        url: "about:blank",
        focused: false,
      });
      const tab = await chrome.tabs.create({
        windowId: other.id,
        url: "about:blank",
        active: false,
      });
      const discarded = await chrome.tabs.discard(tab.id);
      return { quiet: other.tabs[0].id, discarded: discarded.id };
    }, mediaTab.id);
    await page.evaluate(() => document.querySelector("audio").play());
    await settings.bringToFront();
    const button = settings.getByRole("button", {
      name: "Mute all tabs",
      exact: true,
    });
    await button.click();
    await settings.getByText("All tabs muted.", { exact: true }).waitFor();
    assert.equal(await muted(mediaTab.id), true);
    assert.equal(await muted(fixtures.quiet), true);
    const discarded = await worker.evaluate(
      (id) => chrome.tabs.get(id),
      fixtures.discarded,
    );
    assert.equal(discarded.discarded, true);
    assert.equal(discarded.mutedInfo.muted, true);
    assert.equal(
      await page.evaluate(() => document.querySelector("audio").paused),
      false,
    );

    await worker.evaluate(() =>
      chrome.storage.sync.set({ "mods.ui.v1.popupItems": [] }),
    );
    await settings.goto(
      `chrome-extension://${id}/options.html#Toolbar%20popup`,
    );
    await settings.getByRole("button", { name: "Add an item" }).click();
    await settings
      .getByRole("combobox", { name: "Search popup items" })
      .fill("Mute all tabs");
    await settings
      .getByRole("option", { name: "Mute all tabs", exact: true })
      .click();
    await worker.evaluate(
      (id) => chrome.tabs.update(id, { muted: false }),
      mediaTab.id,
    );
    await toolbar.goto(`chrome-extension://${id}/popup.html`);
    await toolbar
      .getByRole("button", { name: "Mute all tabs", exact: true })
      .click();
    for (let i = 0; i < 100 && !(await muted(mediaTab.id)); i++)
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(await muted(mediaTab.id), true);
    console.log(
      "PASS Options and addable toolbar mute across normal windows without waking discarded tabs or pausing playback",
    );
  } finally {
    if (context) await context.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
