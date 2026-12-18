const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { stopWorker } = require("./browser-worker.cjs");

(async () => {
  const profile = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-feature-batch-"),
  );
  const extension = path.join(profile, "extension");
  await fs.cp(".output/chrome-mv3", extension, { recursive: true });
  const manifestPath = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  const permissions = [
    "contextMenus",
    "nativeMessaging",
    "downloads",
    "identity",
    "tabCapture",
  ];
  manifest.permissions.push(...permissions);
  manifest.optional_permissions = manifest.optional_permissions.filter(
    (permission) => !permissions.includes(permission),
  );
  manifest.host_permissions = ["*://*/*"];
  manifest.oauth2 = {
    client_id: "1-test.apps.googleusercontent.com",
    scopes: ["https://www.googleapis.com/auth/youtube.force-ssl"],
  };
  await fs.writeFile(manifestPath, JSON.stringify(manifest));

  const background = path.join(extension, "background.js");
  const hooks = `
    (() => {
      // Native Chrome menus and Google prompts are outside the page DOM.
      const actions = [];
      const items = {};
      const calls = [];
      const originalListen = chrome.contextMenus.onClicked.addListener.bind(chrome.contextMenus.onClicked);
      const originalCreate = chrome.contextMenus.create.bind(chrome.contextMenus);
      chrome.contextMenus.onClicked.addListener = (run) => {
        actions.push(run);
        originalListen(run);
      };
      chrome.contextMenus.create = (item, callback) => {
        items[item.id] = item;
        return originalCreate(item, callback);
      };
      chrome.runtime.sendNativeMessage = async (_host, request) => {
        if (request.action === "ai-status") return { ok: true, desktop: true, meetingProtocol: 2 };
        if (request.action === "meeting-summarize") {
          if (!request.transcript.includes("agreed to ship the fixture"))
            return { ok: false, code: "openai_failed" };
          return { ok: true, notes: {
            summary: "The team confirmed the delivery date.",
            decisions: ["Ship on Friday."],
            actions: ["Prepare the fixture."],
          } };
        }
        calls.push(request);
        if (request.action === "theme-choice") {
          const selected = request.controls.indexOf("dark");
          return { ok: true, index: selected < 0 ? 1 : selected + 1 };
        }
        return { ok: true };
      };
      chrome.tabCapture.getMediaStreamId = async () => "fixture-audio-stream";
      chrome.runtime.connectNative = () => {
        const listeners = [];
        let recording;
        let firstAudio = true;
        return {
          onMessage: { addListener: (listener) => listeners.push(listener) },
          onDisconnect: { addListener() {} },
          disconnect() {},
          postMessage(request) {
            for (const listener of listeners) {
              if (request.action === "meeting-session") {
                recording = request;
                calls.push(request);
                queueMicrotask(() => listener({ event: "started" }));
                if (recording.source === "desktop")
                  queueMicrotask(() => listener(recording.preferences.mode === "realtime"
                    ? { event: "draft", text: "A live draft from desktop output." }
                    : { event: "transcript", text: "The team agreed to ship the fixture from a desktop app." }));
              } else if (request.action === "audio" && firstAudio) {
                firstAudio = false;
                calls.push({ action: "audio", bytes: atob(request.pcm).length });
                queueMicrotask(() => listener({ event: "transcript", text: "The team agreed to ship the fixture on Friday." }));
              } else if (request.action === "flush") {
                calls.push(request);
              } else if (request.action === "stop") {
                calls.push(request);
                queueMicrotask(() => listener({ event: "done" }));
              }
            }
          },
        };
      };
      let connected = false;
      chrome.identity.getAuthToken = async ({ interactive }) => {
        connected ||= interactive;
        return connected ? { token: "fixture-only" } : {};
      };
      let writes = 0;
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (address, init) => {
        const url = new URL(String(address));
        if (url.origin !== "https://www.googleapis.com") return originalFetch(address, init);
        let payload = { items: [] };
        if (url.pathname.endsWith("/channels")) payload.items = [{ id: "test-channel", snippet: { title: "Fixture channel" } }];
        if (url.pathname.endsWith("/playlists")) payload.items = [
          { id: "test-playlist", snippet: { title: "Watch later this week", channelId: "test-channel" } }
        ];
        if (url.pathname.endsWith("/playlistItems")) {
          if (init?.method === "POST") {
            const item = JSON.parse(init.body).snippet;
            if (item.playlistId !== "test-playlist" || item.resourceId.videoId !== "abcdefghijk")
              return new Response("Invalid fixture write", { status: 400 });
            writes++;
          }
          payload.items = writes ? [{ id: "item" }] : [];
        }
        return Response.json(payload);
      };
      globalThis.fixtureContextMenu = { actions, items, calls, get writes() { return writes; } };
    })();
  `;
  await fs.writeFile(
    background,
    hooks + (await fs.readFile(background, "utf8")),
  );
  const offscreen = path.join(extension, "offscreen.js");
  await fs.writeFile(
    offscreen,
    `
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const oscillator = audio.createOscillator();
      const output = audio.createMediaStreamDestination();
      oscillator.connect(output);
      oscillator.start();
      await audio.resume();
      for (const track of output.stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => { stop(); void audio.close(); };
      }
      return output.stream;
    };
  ` + (await fs.readFile(offscreen, "utf8")),
  );
  let busyResponse;
  let requestCount = 0;
  const server = http.createServer((request, response) => {
    if (request.url.startsWith("/busy")) {
      busyResponse = response;
      return;
    }
    response.setHeader("Content-Type", "text/html");
    if (request.url.startsWith("/theme-menu")) {
      response.end(`<!doctype html><style>
        html { background:#fff } html[data-theme=dark] { background: #0d1117 }
        body { min-height: 80vh }
        </style><button aria-haspopup="menu" onclick="document.getElementById('m').hidden=false">
          Appearance
        </button><div id="m" role="menu" hidden><button role="menuitem" onclick="document.documentElement.dataset.theme='dark'">
          Dark
        </button></div>`);
      return;
    }
    if (request.url.startsWith("/target")) {
      requestCount++;
      response.end("<title>Destination</title>");
      return;
    }
    response.end(`<!doctype html><style>
      html { background: #fff; color: #1a1a1a }
      html[data-theme=dark] { background: #0d1117; color: #e6edf3 }
      body { min-height: 80vh }
      </style><title>Source</title>
      <label>Appearance <select onchange="document.documentElement.dataset.theme = this.value">
      <option value="light">Light</option><option value="dark">Dark</option>
      </select></label><a href="/target" target="_blank">Open destination</a>
      <video src="/clip.mp4" preload="none"></video>`);
  });
  let context;
  try {
    const screenshots = process.env.MODS_FEATURE_SCREENSHOTS;
    if (screenshots) await fs.mkdir(screenshots, { recursive: true });
    const capture = async (page, filename) => {
      if (screenshots)
        await page.screenshot({ path: path.join(screenshots, filename) });
    };
    const until = async (read, message) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await read()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail(message);
    };
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      args: [
        `--load-extension=${extension}`,
        `--disable-extensions-except=${extension}`,
        "--autoplay-policy=no-user-gesture-required",
      ],
    });
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const origin = `chrome-extension://${new URL(worker.url()).host}`;
    const source = await context.newPage();
    await source.goto(base);
    const options = await context.newPage();
    const navigate = (route) =>
      options.goto(origin + "/options.html#" + encodeURIComponent(route));
    const toggle = async (route, label) => {
      await navigate(route);
      const checkbox = options.getByRole("checkbox", { name: label });
      await checkbox.click();
      await checkbox.and(options.locator('[aria-checked="true"]')).waitFor();
    };
    const menu = (id, extra = {}) =>
      worker.evaluate(
        async ({ id, extra }) => {
          const [tab] = await chrome.tabs.query({
            active: true,
            lastFocusedWindow: true,
          });
          assertMenu();
          for (const invoke of fixtureContextMenu.actions)
            invoke({ menuItemId: id, pageUrl: tab.url, ...extra }, tab);
          function assertMenu() {
            if (!fixtureContextMenu.items[id])
              throw Error("Missing menu " + id);
          }
        },
        { id, extra },
      );

    await toggle(
      "B&H search",
      "Show Search B&H when I right-click selected text",
    );
    await toggle(
      "Dark mode",
      "Show a shortcut to the separate Dark Reader extension",
    );
    await toggle(
      "Dark mode",
      "Show Use this site’s dark theme in the right-click menu",
    );
    await toggle(
      "Dark mode",
      "Show Find dark mode with AI in the right-click menu",
    );
    await toggle("Video saving", "Show Save video in the right-click menu");
    await toggle(
      "Meetings",
      "Show Transcribe audio from this tab in the right-click menu",
    );
    await context.route("https://www.bhphotovideo.com/**", (route) =>
      route.fulfill({ body: "B&H fixture" }),
    );
    const saveTab = context.waitForEvent("page");
    await source.bringToFront();
    await menu("mods-search-bh", { selectionText: "  lens + filter & case  " });
    const destination = await saveTab;
    await destination.waitForURL(
      (url) => url.searchParams.get("Ntt") === "lens + filter & case",
    );
    await destination.close();

    await source.bringToFront();
    await menu("mods-toggle-dark-reader");
    await source.waitForTimeout(350);
    const calls = () => worker.evaluate(() => fixtureContextMenu.calls);
    assert.equal(
      (await calls()).filter(
        ({ action }) => action === "dark-reader-toggle-site",
      ).length,
      1,
    );
    await menu("mods-native-dark");
    await source.waitForFunction(
      () => document.documentElement.dataset.theme === "dark",
    );
    await navigate("Dark mode");
    const rule = options.getByRole("listitem").filter({ hasText: base });
    await rule.getByText("Learned on this site").waitFor();
    await rule.getByRole("button", { name: "Use automatically" }).click();
    await rule.getByText("Applies on future visits").waitFor();
    await capture(options, "site-dark-themes.png");
    const nativeRegistered = (enabled) =>
      until(
        async () =>
          (
            await worker.evaluate(() =>
              chrome.scripting.getRegisteredContentScripts({
                ids: ["browser-mods-native-dark"],
              }),
            )
          ).length === Number(enabled),
        "Native dark registration didn’t update.",
      );
    await nativeRegistered(true);
    await source.goto(base + "/theme-again");
    await source.waitForFunction(
      () => document.documentElement.dataset.theme === "dark",
    );
    await menu("mods-toggle-dark-reader");
    await source.waitForTimeout(350);
    assert.equal(
      (await calls()).filter(
        ({ action }) => action === "dark-reader-toggle-site",
      ).length,
      1,
    );
    await options.bringToFront();
    await rule.getByRole("button", { name: "Disable" }).click();
    await rule.getByText("Learned on this site").waitFor();
    await nativeRegistered(false);
    await source.bringToFront();
    await source.goto(base + "/light-again");
    assert.equal(await source.locator("html").getAttribute("data-theme"), null);
    await navigate("Overlays");
    const duration = options.getByLabel("Dark mode applied (seconds)");
    await duration.waitFor();
    assert.equal(await duration.inputValue(), "3");
    const timers = options.locator(".overlay-row input");
    const values = () =>
      timers.evaluateAll((inputs) =>
        Object.fromEntries(inputs.map((input) => [input.name, input.value])),
      );
    const allTimers = (seconds) => ({
      dark: seconds,
      markdown: seconds,
      slow: seconds,
      tools: seconds,
      duration: seconds,
      seekDuration: seconds,
      capture: seconds,
      captureError: seconds,
    });
    const saveTimers = async () => {
      await options
        .getByRole("button", { name: "Save overlay settings" })
        .click();
      await options.getByText("Overlay settings saved.").waitFor();
    };
    assert.deepEqual(await values(), allTimers("3"));
    await options.getByLabel("All timers (seconds)").fill("2.5");
    await options
      .getByRole("button", { name: "Apply to all", exact: true })
      .click();
    assert.deepEqual(await values(), allTimers("2.5"));
    await options.getByRole("button", { name: "Turn all off" }).click();
    await saveTimers();
    await options.reload();
    await duration.waitFor();
    assert.deepEqual(await values(), allTimers("0"));
    assert.equal(
      await options.getByLabel(/Show capture progress/).isChecked(),
      false,
    );
    await navigate("Screenshots");
    await options.locator("#overlay-capture").fill("4");
    await saveTimers();
    await navigate("Overlays");
    await duration.waitFor();
    assert.deepEqual(await values(), { ...allTimers("0"), capture: "4" });
    await options.getByRole("button", { name: "Reset to 3 seconds" }).click();
    await saveTimers();
    await navigate("Dark mode");
    await duration.fill("1");
    await options
      .getByRole("button", { name: "Save overlay settings" })
      .click();
    await options.getByText("Overlay settings saved.").waitFor();
    await navigate("Overlays");
    await duration.waitFor();
    assert.deepEqual(await values(), { ...allTimers("3"), dark: "1" });
    await navigate("Page Markdown");
    await options.locator("#overlay-markdown").fill("7");
    await saveTimers();
    await navigate("Overlays");
    await duration.waitFor();
    assert.deepEqual(await values(), {
      ...allTimers("3"),
      dark: "1",
      markdown: "7",
    });
    await capture(options, "overlay-times.png");
    await navigate("Dark mode");
    const importer = options.getByLabel("Dark Reader settings file");
    const file = {
      name: "theme.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          enabled: true,
          theme: { engine: "dynamicTheme", brightness: 95 },
          disabledFor: ["example.org"],
          enabledFor: [],
          customThemes: [
            {
              url: ["127.0.0.1"],
              theme: { engine: "cssFilter", contrast: 110 },
            },
          ],
        }),
      ),
    };
    await importer.setInputFiles(file);
    await options.getByText("Cancel import").click();
    await nativeRegistered(false);
    await importer.setInputFiles(file);
    await options.getByText("Apply import").click();
    await options.getByText(/Dark Reader settings imported/).waitFor();
    await nativeRegistered(true);
    await source.goto(base + "/filter");
    await source.waitForFunction(() =>
      getComputedStyle(document.documentElement).filter.includes("invert"),
    );
    await options.getByRole("button", { name: "Edit 127.0.0.1" }).click();
    await options
      .locator("#dark-sites select")
      .filter({ hasText: "CSS Filter" })
      .last()
      .selectOption("dynamicTheme");
    await options.getByRole("button", { name: "Save site" }).click();
    await source.waitForFunction(
      () =>
        document.documentElement.hasAttribute("data-darkreader-mode") &&
        getComputedStyle(document.documentElement).filter === "none",
    );
    await options
      .getByRole("button", { name: "Remove 127.0.0.1", exact: true })
      .click();
    await options
      .getByRole("button", { name: "Remove 127.0.0.1", exact: true })
      .waitFor({ state: "detached" });
    await worker.evaluate(() =>
      chrome.storage.local.remove("mods.autoDark.notified"),
    );
    await options.reload();
    await options.getByRole("button", { name: "Edit example.org" }).waitFor();
    await nativeRegistered(true);
    await duration.fill("0");
    await saveTimers();
    await source.addInitScript(() => {
      window.noticeShown = false;
      new MutationObserver((records) => {
        if (
          records.some((record) =>
            [...record.addedNodes].some(
              (node) => node.dataset?.browserModsNotice === "Dark mode applied",
            ),
          )
        )
          window.noticeShown = true;
      }).observe(document, { subtree: true, childList: true });
    });
    await source.goto(base + "/automatic-muted");
    await source.waitForFunction(() =>
      document.documentElement.hasAttribute("data-darkreader-mode"),
    );
    await source.waitForTimeout(500);
    assert.equal(await source.evaluate(() => window.noticeShown), false);
    await duration.fill("1");
    await saveTimers();
    await source.goto(base + "/automatic-dark");
    await source.waitForFunction(() =>
      document.documentElement.hasAttribute("data-darkreader-mode"),
    );
    const darkNotice = source.locator(
      '[data-browser-mods-notice="Dark mode applied"]',
    );
    await darkNotice.waitFor();
    await source.bringToFront();
    await darkNotice.hover();
    await source.waitForTimeout(1150);
    assert(await darkNotice.isVisible());
    await source.mouse.move(0, 0);
    await darkNotice.waitFor({ state: "detached", timeout: 2500 });
    assert(await source.locator("html").getAttribute("data-darkreader-mode"));
    await worker.evaluate(() =>
      chrome.storage.local.remove("mods.autoDark.notified"),
    );
    await source.reload();
    await darkNotice.waitFor();
    const darkNoticeBox = await darkNotice.boundingBox();
    assert.ok(darkNoticeBox);
    await capture(source, "automatic-dark-exclusion.png");
    await source.mouse.click(
      darkNoticeBox.x + 84,
      darkNoticeBox.y + darkNoticeBox.height - 26,
    );
    await source.waitForFunction(
      () => !document.documentElement.hasAttribute("data-darkreader-mode"),
    );
    await source.goto(base + "/automatic-dark-excluded");
    assert.equal(
      await source.locator("html").getAttribute("data-darkreader-mode"),
      null,
    );
    await navigate("Dark mode");
    const removeExclusion = options.getByRole("button", {
      name: "Remove exclusion for 127.0.0.1",
    });
    await removeExclusion.click();
    await removeExclusion.waitFor({ state: "detached" });
    await source.goto(base + "/automatic-dark-again");
    await source.waitForFunction(() =>
      document.documentElement.hasAttribute("data-darkreader-mode"),
    );
    const automatic = options.getByRole("checkbox", {
      name: "Automatically darken bright pages",
    });
    await automatic.click();
    await automatic.and(options.locator('[aria-checked="false"]')).waitFor();
    await nativeRegistered(false);
    await source.waitForFunction(
      () => !document.documentElement.hasAttribute("data-darkreader-mode"),
    );
    await source.bringToFront();

    const sitePopup = await context.newPage();
    await sitePopup.goto(origin + "/popup.html");
    await source.bringToFront();
    const switchSite = async (enabled) => {
      assert.deepEqual(
        await sitePopup.evaluate(() =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "run-command",
            command: "toggle-site-dark",
          }),
        ),
        { ok: true },
      );
      await source.waitForFunction(
        (expected) =>
          document.documentElement.hasAttribute("data-darkreader-mode") ===
          expected,
        enabled,
      );
      await nativeRegistered(enabled);
    };
    await switchSite(true);
    await options
      .getByRole("button", { name: "Reset dark mode for 127.0.0.1" })
      .waitFor();
    await source.reload();
    await source.waitForFunction(() =>
      document.documentElement.hasAttribute("data-darkreader-mode"),
    );
    await switchSite(false);
    await sitePopup.close();
    await source.goto(base + "/theme-menu");
    await menu("mods-discover-dark-theme");
    await source.waitForFunction(
      () => document.documentElement.dataset.theme === "dark",
    );
    await navigate("Dark mode");
    await until(
      () =>
        worker.evaluate(async () => {
          const saved = (await chrome.storage.local.get("mods.nativeDark.v1"))[
            "mods.nativeDark.v1"
          ];
          return saved?.[0]?.control.kind === "appearance";
        }),
      "The assisted control was not verified and saved.",
    );
    await rule.getByRole("button", { name: "Use automatically" }).click();
    await nativeRegistered(true);
    await source.bringToFront();
    await source.goto(base + "/theme-menu/again");
    await source.waitForFunction(
      () => document.documentElement.dataset.theme === "dark",
    );
    assert.deepEqual(
      (await calls())
        .filter(({ action }) => action === "theme-choice")
        .map(({ controls }) => controls),
      [["appearance"], ["dark"]],
    );
    await source.goto(base + "/media");

    const opened = context.waitForEvent("page");
    await menu("mods-save-video");
    const video = await opened;
    await video
      .getByRole("heading", { name: "Save video", exact: true })
      .waitFor();
    const videoUrl = video.getByRole("textbox", {
      name: "Video, HLS or DASH URL",
    });
    await videoUrl.waitFor();
    assert.equal(await videoUrl.inputValue(), base + "/clip.mp4");
    await video.getByRole("button", { name: "Save video file" }).waitFor();
    await capture(video, "save-video.png");
    await video.close();

    await navigate("Performance");
    const limit = options.getByLabel("Simultaneous loads");
    const pause = options.getByLabel("Pause at the limit (seconds)");
    await limit.waitFor();
    assert.equal(await limit.inputValue(), "5");
    assert.equal(await pause.inputValue(), "10");
    await capture(options, "tab-load-protection.png");
    await limit.fill("1");
    await pause.fill("2");
    await options
      .getByRole("button", { name: "Save tab-loading settings" })
      .click();
    await options.getByText("Saved tab-loading settings.").waitFor();
    await navigate("Link opening rules");
    await options
      .getByRole("checkbox", {
        name: "Always open new-tab links in the background",
      })
      .click();
    await until(
      async () =>
        (
          await worker.evaluate(() =>
            chrome.scripting.getRegisteredContentScripts({
              ids: ["browser-mods-link-opening-rules"],
            }),
          )
        ).length === 1,
      "The background link rule was not registered.",
    );
    await source.bringToFront();
    await source.reload();
    // The tab stays in a real Chrome loading state until the server ends its response.
    await worker.evaluate(
      (url) => chrome.tabs.create({ url, active: false }),
      base + "/busy",
    );
    for (let attempt = 0; !busyResponse && attempt < 60; attempt++)
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(busyResponse);
    const waiting = context.waitForEvent("page");
    await source.getByRole("link", { name: "Open destination" }).click();
    const queued = await waiting;
    await queued.waitForURL(/tab-wait\.html#/);
    assert.equal(requestCount, 0);
    const holdStarted = Date.now();
    busyResponse.end("Finished");
    await queued.waitForURL(base + "/target");
    assert.ok(
      Date.now() - holdStarted >= 1450,
      "short loads must not end the configured hold early",
    );
    assert.equal(requestCount, 1);
    assert.equal(
      await worker.evaluate(
        async () =>
          (
            await chrome.tabs.query({ active: true, lastFocusedWindow: true })
          )[0].url,
      ),
      source.url(),
    );

    await context.route("https://www.youtube.com/**", (route) =>
      route.fulfill({ body: "<title>Fixture video</title>" }),
    );
    await source.bringToFront();
    await source.goto("https://www.youtube.com/watch?v=abcdefghijk");
    const controls = await context.newPage();
    await controls.goto(origin + "/popup.html");
    await worker.evaluate(() =>
      chrome.storage.sync.set({ "mods.ui.v1.placement": "centered" }),
    );
    await source.bringToFront();
    const shown = await controls.evaluate(() =>
      chrome.runtime.sendMessage({
        target: "background",
        type: "run-command",
        command: "save-bookmark",
      }),
    );
    assert.equal(shown.ok, true);
    await source
      .locator("#browser-mods-launcher")
      .waitFor({ state: "attached" });
    let picker;
    for (let attempt = 0; attempt < 80 && !picker; attempt++) {
      picker = source
        .frames()
        .find((frame) => frame.url().includes("/launcher.html"));
      if (!picker) await source.waitForTimeout(25);
    }
    assert.ok(picker);
    await picker
      .getByRole("button", { name: "YouTube playlists", exact: true })
      .click();
    await picker.getByRole("button", { name: "Connect to YouTube" }).click();
    await picker
      .getByRole("button", { name: "Watch later this week · Fixture channel" })
      .click();
    await capture(source, "youtube-playlist-confirmation.png");
    await picker
      .getByRole("button", {
        name: "Add to Watch later this week as Fixture channel",
      })
      .click();
    await picker.getByText("Added the video.").waitFor();
    await picker
      .getByRole("button", { name: "Watch later this week · Fixture channel" })
      .click();
    await picker
      .getByRole("button", {
        name: "Add to Watch later this week as Fixture channel",
      })
      .click();
    await picker.getByText("This video is already in that playlist.").waitFor();
    assert.equal(await worker.evaluate(() => fixtureContextMenu.writes), 1);

    await source.goto(base + "/meeting");
    await source.bringToFront();
    const captured = context.waitForEvent("page");
    await menu("mods-transcribe-tab");
    const meeting = await captured;
    await meeting
      .getByRole("heading", { name: "Meetings", exact: true })
      .waitFor();
    const transcript = meeting.getByText(
      "The team agreed to ship the fixture on Friday.",
      { exact: true },
    );
    await transcript.waitFor();
    await meeting
      .locator("summary")
      .filter({ hasText: "Audio controls" })
      .click();
    await meeting.getByRole("button", { name: "Send chunk now" }).click();
    await until(
      async () =>
        (await calls()).filter(({ action }) => action === "flush").length === 1,
      "The tab’s buffered audio wasn’t sent.",
    );
    assert.ok(
      (await calls()).some(
        ({ action, bytes }) => action === "audio" && bytes === 9600,
      ),
    );
    const parallelView = await context.newPage();
    await parallelView.goto(origin + "/meeting.html?panel=1");
    await parallelView
      .getByText("The team agreed to ship the fixture on Friday.", {
        exact: true,
      })
      .waitFor();
    await parallelView.getByRole("button", { name: "Stop recording" }).click();
    await meeting.getByText("Meeting ended · Tab playback · Chunks").waitFor();
    await meeting
      .getByRole("button", { name: "Generate notes", exact: true })
      .click();
    await parallelView
      .getByText("Prepare the fixture.", { exact: true })
      .waitFor();
    await capture(meeting, "meeting-notes.png");
    await meeting.getByRole("button", { name: "New meeting" }).click();
    await parallelView.getByLabel("Audio source").selectOption("loopback");
    await parallelView.getByRole("button", { name: "Start meeting" }).click();
    await meeting
      .getByText("The team agreed to ship the fixture from a desktop app.", {
        exact: true,
      })
      .waitFor();
    const stopDesktop = (view) =>
      view.evaluate(() =>
        chrome.runtime.sendMessage({ type: "mods.meeting.stop" }),
      );
    assert.deepEqual(
      await Promise.all([stopDesktop(meeting), stopDesktop(parallelView)]),
      [{ ok: true }, { ok: true }],
    );
    await parallelView
      .getByText("Meeting ended · Desktop output · Chunks")
      .waitFor();
    assert.equal(
      (await calls()).filter(({ action }) => action === "stop").length,
      2,
    );
    await meeting.getByRole("button", { name: "New meeting" }).click();
    await meeting.getByText("Transcription settings", { exact: true }).click();
    await meeting
      .getByRole("combobox", { name: "Transcription mode", exact: true })
      .click();
    await meeting
      .getByRole("option", { name: "Realtime", exact: true })
      .click();
    await meeting
      .getByRole("button", { name: "Save transcription settings" })
      .click();
    await meeting.getByText("Transcription settings saved.").waitFor();
    await capture(meeting, "meeting-realtime-settings.png");
    await parallelView.getByLabel("Audio source").selectOption("loopback");
    await parallelView.getByRole("button", { name: "Start meeting" }).click();
    await meeting
      .getByText("A live draft from desktop output.", { exact: true })
      .waitFor();
    await context.grantPermissions(["clipboard-read"], { origin: base });
    await meeting.bringToFront();
    await meeting
      .getByRole("button", { name: "Copy transcript", exact: true })
      .click();
    await meeting.getByText("Copied.", { exact: true }).waitFor();
    await source.bringToFront();
    assert.equal(
      await source.evaluate(() => navigator.clipboard.readText()),
      "A live draft from desktop output.",
    );
    assert.equal(
      await meeting.getByRole("button", { name: "Send chunk now" }).count(),
      0,
    );
    await meeting.getByRole("button", { name: "Stop recording" }).click();
    await meeting
      .getByText("Meeting ended · Desktop output · Realtime")
      .waitFor();
    await meeting.bringToFront();
    await meeting.getByRole("button", { name: "Open in sidebar" }).click();
    await until(
      async () =>
        (
          await worker.evaluate(() =>
            chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }),
          )
        ).some(({ documentUrl }) =>
          documentUrl?.endsWith("/assistant.html?view=meeting"),
        ),
      "Chrome didn’t open the Meetings sidebar.",
    );
    // Stop the real worker while a page is queued and wake it by ending a live load.
    await source.bringToFront();
    busyResponse = undefined;
    await worker.evaluate(
      (url) => chrome.tabs.create({ url, active: false }),
      base + "/busy?restart",
    );
    await until(
      () => !!busyResponse,
      "The restart fixture did not hold a loading tab.",
    );
    const suspendedOpen = context.waitForEvent("page");
    const beforeRestart = Date.now();
    await source.getByRole("link", { name: "Open destination" }).click();
    const suspendedTab = await suspendedOpen;
    await suspendedTab.waitForURL(/tab-wait\.html#/);
    const queueState = () =>
      worker.evaluate(async () => {
        const key = "mods.tabLoad.queue.v1";
        return {
          queue: (await chrome.storage.session.get(key))[key] ?? null,
          alarm: (await chrome.alarms.get("mods.tabLoad.resume")) ?? null,
        };
      });
    let suspendedState;
    try {
      await until(async () => {
        suspendedState = await queueState();
        return suspendedState.queue?.jobs.length === 1 && suspendedState.alarm;
      }, "The queued navigation and its recovery alarm were not saved.");
    } catch (error) {
      console.error(suspendedState);
      throw error;
    }
    const stopped = await stopWorker(
      context,
      options,
      new URL(worker.url()).host,
    );
    try {
      busyResponse.end("Resumed");
      await suspendedTab.waitForURL(base + "/target", { timeout: 6000 });
      assert.equal(stopped.restarts(), 1);
      assert.ok(
        Date.now() - beforeRestart >= 1600,
        "The queued hold must survive worker suspension.",
      );
      assert.equal(requestCount, 2);
    } finally {
      await stopped.close();
    }
    console.log(
      "PASS context menus, local and assisted dark themes, load queue, video handoff, YouTube duplicate protection and shared meeting capture",
    );
  } finally {
    busyResponse?.end();
    await context?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
