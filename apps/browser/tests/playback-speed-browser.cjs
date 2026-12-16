const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

function silence() {
  const samples = 8_000 * 60;
  const wav = Buffer.alloc(44 + samples, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples, 40);
  return wav;
}

async function until(read, message) {
  const end = Date.now() + 9_000;
  while (Date.now() < end) {
    if (await read()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.fail(message);
}

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mods-playback-"));
  const extension = path.join(directory, "extension");
  const preferencesKey = "mods.playbackSpeed.v1";
  const rulesKey = "mods.playbackSpeed.rules.v1";
  const runtimeKey = "mods.playbackSpeed.runtime";
  const scriptId = "browser-mods-playback-speed";
  const wav = silence();
  let base;
  const server = http.createServer((request, response) => {
    if (request.url === "/silence.wav") {
      response.setHeader("Content-Type", "audio/wav");
      response.setHeader("Accept-Ranges", "bytes");
      const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
      if (match) {
        const start = Number(match[1]);
        const end = Math.min(
          match[2] ? Number(match[2]) : wav.length - 1,
          wav.length - 1,
        );
        response.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${wav.length}`,
          "Content-Length": end - start + 1,
        });
        response.end(wav.subarray(start, end + 1));
      } else {
        response.setHeader("Content-Length", wav.length);
        response.end(wav);
      }
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (request.url === "/frames") {
      response.end(`<iframe src="${base}/player" title="Same-site player"></iframe>
        <iframe src="${base.replace("127.0.0.1", "localhost")}/player" title="Embedded player"></iframe>`);
      return;
    }
    if (request.url === "/idle") {
      response.end("<title>No media</title><p>Nothing playing</p>");
      return;
    }
    response.end(`<title>Media fixture</title><main><input aria-label="Notes"><canvas width="160" height="90"></canvas><div id="slot"></div></main>
      <script>
        window.pageKeys=[]
        for (const type of ["keydown","keyup"])window.addEventListener(type,event=>window.pageKeys.push(type+"-"+event.code),true)
        window.addPlayer = (id) => {
          const media = document.createElement("audio");
          media.id = id;
          media.src = "/silence.wav";
          document.querySelector("#slot").append(media);
          return media;
        };
        window.addVideo = () => {
          const video = document.createElement("video");
          const canvas = document.querySelector("canvas");
          canvas.getContext("2d").fillRect(0, 0, 128, 64);
          video.srcObject = canvas.captureStream(1);
          video.id = "video";
          video.muted = true;
          document.querySelector("#slot").append(video);
          void video.play();
        };
        window.addPlayer("audio");
      </script>`);
  });

  let browser;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    const manifestPath = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    // Exercise two individual grants with the production bundle. They are
    // pre-approved by the disposable fixture to avoid a native permission prompt.
    manifest.host_permissions = ["http://127.0.0.1/*", "http://localhost/*"];
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    browser = await chromium.launchPersistentContext(
      path.join(directory, "profile"),
      {
        channel: "chromium",
        viewport: { width: 1024, height: 820 },
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
          "--autoplay-policy=no-user-gesture-required",
        ],
      },
    );
    browser.setDefaultTimeout(9_000);
    const worker =
      browser.serviceWorkers()[0] ??
      (await browser.waitForEvent("serviceworker"));
    const origin = `chrome-extension://${new URL(worker.url()).host}`;
    const popup = await browser.newPage();
    const page = await browser.newPage();
    const options = await browser.newPage();
    const errors = [];
    for (const tab of [page, popup, options])
      tab.on("pageerror", (error) => errors.push(error.message));

    const waitForRuntime = (check) =>
      until(
        () =>
          options.evaluate(
            async ({ runtimeKey, check }) => {
              const state = (await chrome.storage.local.get(runtimeKey))[
                runtimeKey
              ];
              return (
                state &&
                Object.entries(check).every(
                  ([key, value]) => state.settings[key] === value,
                )
              );
            },
            { runtimeKey, check },
          ),
        "Playback settings did not take effect.",
      );
    const installed = (present) =>
      until(
        () =>
          options.evaluate(
            async ({ scriptId, present }) =>
              (
                await chrome.scripting.getRegisteredContentScripts({
                  ids: [scriptId],
                })
              ).length >
                0 ===
              present,
            { scriptId, present },
          ),
        "Playback content registration did not match the feature state.",
      );
    const rate = (player, value, frame = page) =>
      frame.waitForFunction(
        ([id, rate]) => document.getElementById(id)?.playbackRate === rate,
        [player, value],
      );
    const time = (value) =>
      page.waitForFunction(
        (time) =>
          Math.abs(document.querySelector("audio").currentTime - time) < 0.25,
        value,
      );
    const popupPanel = popup.getByRole("region", { name: "Playback Speed" });

    await page.goto(base + "/player");
    await page.waitForFunction(
      () => document.querySelector("audio").readyState > 0,
    );
    await options.goto(origin + "/options.html#Profiles");
    await options.getByRole("link", { name: "Edit Personal" }).waitFor();
    await options.goto(origin + "/options.html#Playback%20Speed");
    await options
      .getByRole("heading", { name: "Playback Speed", exact: true })
      .waitFor();
    if (process.env.MODS_PLAYBACK_SCREENSHOTS) {
      const target = process.env.MODS_PLAYBACK_SCREENSHOTS;
      await fs.mkdir(target, { recursive: true });
      await options.screenshot({ path: path.join(target, "settings.png") });
    }
    const toggle = options.getByRole("checkbox", {
      name: "Enable Playback Speed",
    });
    const save = options.getByRole("button", {
      name: "Save playback settings",
    });
    assert.equal(await toggle.isChecked(), false);
    await installed(false);
    await toggle.click();
    await save.click();
    await waitForRuntime({ enabled: true });
    await installed(true);
    await page.bringToFront();
    // Wait for adoption of an already-open tab.
    await popup.goto(origin + "/popup.html");
    await popupPanel
      .getByRole("status", { name: "Current playback speed" })
      .waitFor();
    assert.match(await popupPanel.innerText(), /Playback Speed\s+1×/);

    if (process.env.MODS_PLAYBACK_SCREENSHOTS)
      await popup.screenshot({
        path: path.join(process.env.MODS_PLAYBACK_SCREENSHOTS, "popup.png"),
      });
    await page.keyboard.press("ArrowUp");
    await rate("audio", 1.5);
    const indicator = page.locator(".browser-mods-playback-indicator");
    await indicator.waitFor();
    const hudBox = await indicator.boundingBox();
    assert(Math.abs(hudBox.x + hudBox.width / 2 - 512) < 3);
    assert(hudBox.y > 650);
    if (process.env.MODS_PLAYBACK_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.MODS_PLAYBACK_SCREENSHOTS, "indicator.png"),
      });
    await popupPanel
      .locator("output")
      .filter({ hasText: /^1\.5×$/ })
      .waitFor();
    await page.bringToFront();
    await page.keyboard.press("ArrowDown");
    await rate("audio", 1);
    await page.waitForFunction(
      () => document.querySelector("audio").seekable.length > 0,
    );
    await page.keyboard.press("ArrowRight");
    await time(5);
    await page.keyboard.press("ArrowLeft");
    await time(0);
    await page.getByRole("textbox", { name: "Notes" }).focus();
    await page.keyboard.press("ArrowUp");
    assert.equal(
      await page.locator("#audio").evaluate((audio) => audio.playbackRate),
      1,
    );
    await indicator.waitFor({ state: "detached", timeout: 6_500 });
    await page.locator("canvas").click();
    await popupPanel
      .getByRole("button", { name: "Toggle preferred speed 1.5×" })
      .click();
    await rate("audio", 1.5);
    await popupPanel.getByRole("button", { name: "Reset to 1×" }).click();
    await rate("audio", 1);
    const delays = [];
    for (let i = 0; i < 15; i++) {
      const mark = performance.now();
      await page.keyboard.press(i % 2 ? "ArrowDown" : "ArrowUp");
      await rate("audio", i % 2 ? 1 : 1.5);
      delays.push(performance.now() - mark);
    }
    delays.sort((a, b) => a - b);
    console.log(
      `Playback key fixture (15 samples) p50 ${delays[7].toFixed(1)} ms, p95 ${delays.at(-1).toFixed(1)} ms`,
    );
    await page.keyboard.press("ArrowDown");

    await page.reload();
    await page.waitForFunction(
      () => document.querySelector("audio").readyState > 0,
    );
    await page.keyboard.press("ArrowUp");
    await rate("audio", 1.5);
    assert.deepEqual(await page.evaluate(() => window.pageKeys), []);
    await page.keyboard.press("ArrowDown");
    await options.getByText(/Playback keys suppress/).waitFor();
    await options.getByText("In-page shortcuts", { exact: true }).click();
    await options.getByRole("button", { name: "Add shortcut rule" }).click();
    const rule = options.getByRole("group", { name: "Shortcut rule 1" });
    await rule
      .getByRole("textbox", { name: "Domain or URL prefix" })
      .fill(base + "/player");
    await save.click();
    const waitMode = (mode) =>
      until(
        () =>
          options.evaluate(
            async ({ runtimeKey, mode }) =>
              ((await chrome.storage.local.get(runtimeKey))[runtimeKey].settings
                .shortcutRules[0]?.mode ?? "none") === mode,
            { runtimeKey, mode },
          ),
        "Shortcut rule did not take effect",
      );
    await waitMode("page");
    await page.bringToFront();
    await page.keyboard.press("ArrowUp");
    await rate("audio", 1);
    assert.deepEqual(await page.evaluate(() => window.pageKeys.splice(0)), [
      "keydown-ArrowUp",
      "keyup-ArrowUp",
    ]);
    await rule.getByLabel("Shortcut behavior").click();
    await options.getByRole("option", { name: "Run both shortcuts" }).click();
    await rule
      .getByRole("checkbox", { name: "Use custom keys on this site" })
      .click();
    await rule.getByRole("textbox", { name: "Increase speed" }).press("KeyK");
    await save.click();
    await waitMode("both");
    await page.bringToFront();
    await page.keyboard.press("KeyK");
    await rate("audio", 1.5);
    assert.deepEqual(await page.evaluate(() => window.pageKeys.splice(0)), [
      "keydown-KeyK",
      "keyup-KeyK",
    ]);
    await page.keyboard.press("ArrowDown");
    await rate("audio", 1);
    await rule.getByText("Remove shortcut rule").click();
    await options.getByText("Playback overlay", { exact: true }).click();
    await options.getByLabel("Overlay size", { exact: true }).click();
    await options.getByRole("option", { name: "Large", exact: true }).click();
    assert.equal(
      await options.getByLabel("Text size", { exact: true }).inputValue(),
      "26",
    );
    assert.equal(
      await options.getByLabel("Padding", { exact: true }).inputValue(),
      "16",
    );
    await options.getByLabel("Overlay theme").click();
    await options.getByRole("option", { name: "Black", exact: true }).click();
    await options.getByLabel("Padding", { exact: true }).press("End");
    await save.click();
    await waitMode("none");
    await page.bringToFront();
    await page.keyboard.press("ArrowUp");
    await rate("audio", 1.5);
    assert((await indicator.boundingBox()).height > 80);
    await page.keyboard.press("ArrowDown");
    await options.getByLabel("Speed duration (seconds)").fill("0");
    await save.click();
    await until(
      () =>
        options.evaluate(
          async (key) =>
            (await chrome.storage.local.get(key))[key].settings.overlay
              .duration === 0,
          runtimeKey,
        ),
      "Muted speed indicator did not reach playback runtime",
    );
    await page.bringToFront();
    await page.keyboard.press("ArrowUp");
    await rate("audio", 1.5);
    assert.equal(await indicator.count(), 0);
    await page.keyboard.press("ArrowDown");
    await options.getByText("Reset overlay", { exact: true }).click();
    await save.click();
    await page.bringToFront();
    await page.evaluate(() => window.addVideo());
    await popupPanel.getByRole("button", { name: /^Video \d/ }).waitFor();
    const video = popupPanel.getByRole("button", { name: /^Video \d/ });
    await video.click();
    assert.equal(
      await popupPanel
        .getByRole("button", { name: /Seek forward/ })
        .isDisabled(),
      true,
    );
    if (process.env.MODS_PLAYBACK_SCREENSHOTS)
      await popup.screenshot({
        path: path.join(
          process.env.MODS_PLAYBACK_SCREENSHOTS,
          "popup-players.png",
        ),
      });
    assert.equal(
      await popupPanel
        .getByRole("button", { name: "Increase speed" })
        .isDisabled(),
      true,
    );
    await page.locator("#video").evaluate((video) => {
      video.srcObject = null;
      video.src = "/silence.wav";
      video.load();
    });
    await popupPanel.getByRole("button", { name: "Increase speed" }).click();
    await rate("video", 1.5);
    assert.equal(
      await page.locator("#audio").evaluate((audio) => audio.playbackRate),
      1,
    );
    await page.bringToFront();
    const fullscreen = await page.locator("main").evaluate((main) =>
      main.requestFullscreen().then(
        () => true,
        () => false,
      ),
    );
    if (fullscreen) {
      await page.keyboard.press("ArrowUp");
      await rate("video", 2);
      await indicator.waitFor();
      await page.evaluate(() => document.exitFullscreen());
    }

    // A previously controlled player remains in the DOM after another starts.
    await page.evaluate(async () => {
      document.querySelector("#video").pause();
      const next = document.createElement("video");
      next.id = "next";
      next.src = "/silence.wav";
      next.muted = true;
      document.querySelector("#slot").append(next);
      await next.play();
    });
    await rate("next", 1);
    await page.keyboard.press("ArrowUp");
    assert.equal(
      await page.locator("#next").evaluate((v) => v.playbackRate),
      1.5,
    );
    await page.locator("#next").evaluate((v) => {
      v.addEventListener(
        "ratechange",
        () => {
          if (v.playbackRate === 2) {
            v.dataset.reset = "yes";
            v.playbackRate = 1;
          }
        },
        { once: true },
      );
    });
    await page.keyboard.press("ArrowUp");
    await page.waitForFunction(
      () => document.querySelector("#next").dataset.reset === "yes",
      null,
      { timeout: 3000 },
    );
    await rate("next", 2);
    // A persistent reset must converge, and the indicator must reflect 1×.
    await page.locator("#next").evaluate((v) => {
      window.resets = 0;
      v.addEventListener("ratechange", () => {
        if (v.playbackRate !== 1 && window.resets < 8) {
          window.resets++;
          v.playbackRate = 1;
        }
      });
    });
    await page.keyboard.press("ArrowUp");
    await page.waitForFunction(() => window.resets >= 4);
    await rate("next", 1);
    // Read the closed shadow tree through Chromium's accessibility surface.
    const session = await browser.newCDPSession(page);
    await until(
      async () =>
        (await session.send("Accessibility.getFullAXTree")).nodes.some(
          (node) =>
            node.role.value === "StaticText" && node.name?.value === "1×",
        ),
      "Indicator kept the rejected speed",
    );
    await session.detach();
    assert.equal(await page.evaluate(() => window.resets), 4);
    await page.locator("#next").evaluate((v) => v.remove());
    await indicator.waitFor({ state: "detached", timeout: 1000 });

    await options.bringToFront();
    await options
      .getByText("Import Video Speed Controller settings", { exact: true })
      .click();
    await options.getByLabel("Video Speed Controller export").setInputFiles({
      name: "videospeed-settings.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          siteRules: [
            { pattern: "example.org", enabled: false, speed: null },
            { pattern: base + "/approved", enabled: true, speed: 1.75 },
          ],
          keyBindings: [
            { action: "faster", code: "KeyD", value: 0.5 },
            { action: "mark", code: "KeyM" },
          ],
          controllerCSS: "vsc-controller { top: 0; }",
        }),
      ),
    });
    await options.getByText("Skipped items (2)", { exact: true }).waitFor();
    assert.equal(
      await options
        .getByRole("checkbox", {
          name: "Replace the arrow defaults with imported bindings",
        })
        .isChecked(),
      false,
    );
    assert.equal(await options.locator(".playback-rule-list li").count(), 0);
    await options.getByRole("button", { name: "Apply import" }).click();
    await options
      .locator(".playback-rule-list")
      .getByText("example.org", { exact: true })
      .waitFor();
    await options.getByText("Paste exclusions", { exact: true }).click();
    await options
      .getByLabel("Hostnames or URL prefixes, one per line")
      .fill("blocked.example\naudio.example");
    await options.getByRole("button", { name: "Preview exclusions" }).click();
    await options
      .getByText("2 exclusions ready to add.", { exact: true })
      .waitFor();
    assert.equal(
      await options
        .locator(".playback-rule-list")
        .getByText("blocked.example", { exact: true })
        .count(),
      0,
    );
    await options
      .getByRole("button", { name: "Add exclusions", exact: true })
      .click();
    await options
      .locator(".playback-rule-list")
      .getByText("blocked.example", { exact: true })
      .waitFor();
    await options
      .getByRole("button", { name: "Disable Exclude rule for blocked.example" })
      .click();
    await options
      .getByRole("button", { name: "Enable Exclude rule for blocked.example" })
      .waitFor();
    await options.reload();
    await options
      .getByRole("button", { name: "Enable Exclude rule for blocked.example" })
      .click();
    await options
      .getByRole("button", { name: "Disable Exclude rule for blocked.example" })
      .waitFor();
    await options.getByRole("combobox", { name: "Site access mode" }).click();
    await options.getByRole("option", { name: "Whitelist" }).click();
    await save.click();
    await waitForRuntime({ mode: "whitelist" });
    await page.bringToFront();
    await page.goto(base + "/approved-old");
    await page.waitForFunction(
      () => document.querySelector("audio").readyState > 0,
    );
    await page.keyboard.press("ArrowUp");
    assert.equal(
      await page.locator("#audio").evaluate((audio) => audio.playbackRate),
      1,
    );
    await page.evaluate(() => history.pushState({}, "", "/approved/subpage"));
    await rate("audio", 1.75);
    await page.keyboard.press("ArrowUp");
    await rate("audio", 2.25);
    await page.evaluate(() => history.pushState({}, "", "/elsewhere"));
    await page.keyboard.press("ArrowUp");
    assert.equal(
      await page.locator("#audio").evaluate((audio) => audio.playbackRate),
      2.25,
    );
    await page.bringToFront();
    await popup.goto(origin + "/popup.html");
    await popupPanel.getByRole("button", { name: "Allow this site" }).click();
    await popupPanel
      .getByRole("button", { name: "Exclude this site" })
      .waitFor();

    await options.bringToFront();
    await options.getByRole("combobox", { name: "Site access mode" }).click();
    await options.getByRole("option", { name: "Blacklist" }).click();
    await save.click();
    await waitForRuntime({ mode: "blacklist" });
    await page.bringToFront();
    await page.goto(base + "/frames");
    const frames = page.frames().slice(1);
    assert.equal(frames.length, 2);
    await Promise.all(
      frames.map((frame) =>
        frame.waitForFunction(
          () => document.querySelector("audio")?.readyState,
        ),
      ),
    );
    await popup.goto(origin + "/popup.html");
    await popupPanel.getByRole("button", { name: "Audio 2" }).waitFor();
    await popupPanel.getByRole("button", { name: "Audio 2" }).click();
    await popupPanel.getByRole("button", { name: "Increase speed" }).click();
    await page
      .waitForFunction(
        () =>
          document
            .querySelector("iframe")
            .contentDocument.querySelector("audio").playbackRate !== 1,
        undefined,
        { timeout: 650 },
      )
      .catch(() => {});
    const rates = await Promise.all(
      frames.map((frame) =>
        frame.locator("#audio").evaluate((audio) => audio.playbackRate),
      ),
    );
    assert.deepEqual(rates.sort(), [1, 1.5]);
    await popupPanel.getByRole("button", { name: "Exclude this site" }).click();
    await popupPanel.waitFor({ state: "hidden" });
    await frames[0].locator("canvas").click();
    const before = await frames[0]
      .locator("#audio")
      .evaluate((audio) => audio.playbackRate);
    await page.keyboard.press("ArrowUp");
    await rate("audio", before, frames[0]);
    await options.bringToFront();
    await options.reload();
    await options
      .locator(".playback-rule-list")
      .getByText("127.0.0.1", { exact: true })
      .first()
      .waitFor();
    const profile = await options.evaluate(async () => {
      const saved = (
        await chrome.storage.local.get("mods.settingsProfiles.v1")
      )["mods.settingsProfiles.v1"];
      return saved.profiles.find(({ name }) => name === "Personal");
    });
    assert(
      profile.values[rulesKey].some(
        (rule) => rule.pattern === "127.0.0.1" && rule.mode === "exclude",
      ),
    );
    assert.equal(profile.values[preferencesKey].mode, "blacklist");
    await options.goto(origin + "/options.html#Profiles");
    const personal = options
      .getByRole("listitem")
      .filter({ has: options.getByRole("link", { name: "Edit Personal" }) });
    await personal.getByRole("button", { name: "Sync profile" }).click();
    await personal.getByRole("button", { name: "Share profile" }).click();
    await until(
      () =>
        options.evaluate(
          async ({ preferencesKey, rulesKey, id }) => {
            const stored = await chrome.storage.sync.get();
            const prefix = "mods.sharedProfile.v1." + id;
            const header = stored[prefix];
            if (!header?.count) return false;
            const chunks = Array.from(
              { length: header.count },
              (_, index) => stored[prefix + "." + index],
            );
            if (
              chunks.some((item) => !item || item.revision !== header.revision)
            )
              return false;
            const snapshot = JSON.parse(
              new TextDecoder().decode(
                Uint8Array.from(
                  atob(chunks.map((item) => item.chunk).join("")),
                  (char) => char.charCodeAt(0),
                ),
              ),
            );
            return (
              snapshot.values[preferencesKey]?.enabled === true &&
              snapshot.values[rulesKey]?.some(
                (rule) =>
                  rule.pattern === "blocked.example" && rule.mode === "exclude",
              )
            );
          },
          { preferencesKey, rulesKey, id: profile.id },
        ),
      "The shared Personal profile did not include Playback Speed.",
    );
    await options.goto(origin + "/options.html#Playback%20Speed");
    await toggle.click();
    await save.click();
    await waitForRuntime({ enabled: false });
    await installed(false);
    await page.goto(base + "/idle");
    await page.bringToFront();
    await popup.goto(origin + "/popup.html");
    await popup
      .getByRole("heading", { name: "Make this popup yours" })
      .waitFor();
    assert.equal(await popupPanel.count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      "Packaged playback controls, popup, import, site modes, frames and teardown passed",
    );
  } finally {
    await browser?.close();
    server.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
