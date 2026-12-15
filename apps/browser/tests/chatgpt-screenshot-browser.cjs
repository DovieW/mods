// Exercise the packaged worker and content script with a local ChatGPT composer
// fixture. A disposable manifest supplies the capture grant in headless Chrome.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");

const sourceUrl = "https://screenshot.example.test/source";
const command = "copy-screenshot-to-chatgpt";
const activityKey = "mods.chatgptScreenshot.activity";

async function until(read, predicate, reason) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw Error(reason);
}

(async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-chatgpt-screenshot-"),
  );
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
    manifest.host_permissions = ["<all_urls>"];
    if (process.platform === "linux") {
      // The disposable profile cannot accept a native messaging prompt.
      manifest.permissions.push("nativeMessaging");
      manifest.optional_permissions = manifest.optional_permissions.filter(
        (permission) => permission !== "nativeMessaging",
      );
    }
    await fs.writeFile(manifestFile, JSON.stringify(manifest));

    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        viewport: { width: 800, height: 600 },
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    context.setDefaultTimeout(10000);
    await context.route("https://screenshot.example.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<title>Screenshot fixture</title>
          <style>html,body{background:#0766b5}textarea{width:160px}</style>
          <textarea aria-label="Paste receiver"></textarea><script>
          window.pasted = null;
          document.addEventListener('paste', async (event) => {
            event.preventDefault();
            const file = event.clipboardData.files[0];
            window.pasted = file
              ? { pixels: [...new Uint8Array(await file.arrayBuffer())] }
              : { text: event.clipboardData.getData('text/plain') };
          });
          </script>`,
      }),
    );
    await context.route("https://chatgpt.com/**", (route) => {
      const id = new URL(route.request().url()).pathname.split("/").pop();
      return route.fulfill({
        contentType: "text/html",
        body: `<form>
          <div data-above-composer-conversation-id="${id === "alpha" ? "chatgpt:" + id : id}"></div>
          ${id === "before-alpha" ? '<div data-composer-attachments><div data-filename="existing.png"></div></div>' : ""}

          <div data-composer-input><div contenteditable="true" role="textbox">Unsent text</div></div>
          <button type="submit">Send</button>
          </form>
          <script>
          window.received = [];
          window.submits = 0;
          document.querySelector('form').addEventListener('submit', (event) => {
            event.preventDefault(); window.submits++;
          });
          document.querySelector('[contenteditable]').addEventListener('paste', async (event) => {
            event.preventDefault();
            const file = event.clipboardData.files[0];
            if (!file) return;
            const pixels = [...new Uint8Array(await file.arrayBuffer())];
            window.received.push({ name: file.name, pixels });
            if (window.ignoreAttachment) return;
            const chip = document.createElement('div');
            chip.dataset.filename = file.name;
            chip.setAttribute('aria-busy','true');
            let tray = document.querySelector('[data-composer-attachments]');
            if (!tray) {
              tray = document.createElement('div');
              tray.setAttribute('data-composer-attachments', '');
              document.querySelector('form').prepend(tray);
            }
            tray.appendChild(chip);
            setTimeout(() => chip.removeAttribute('aria-busy'), 100);
          });
          </script>`,
      });
    });

    let worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const extensionUrl = `chrome-extension://${new URL(worker.url()).host}`;
    const options = await context.newPage();
    await options.goto(extensionUrl + "/options.html#Screenshots");
    const copySwitch = options.getByRole("checkbox", {
      name: "Also copy to clipboard",
    });
    const windowField = options.getByRole("spinbutton", {
      name: /Recent ChatGPT activity window/,
    });
    await copySwitch.waitFor();
    assert.equal(await copySwitch.isChecked(), true);
    assert.equal(
      await options
        .getByRole("checkbox", { name: /Paste into the ChatGPT desktop app/ })
        .isChecked(),
      false,
    );
    assert.equal(await windowField.inputValue(), "60");
    assert.equal(
      (
        await worker.evaluate(() =>
          chrome.scripting.getRegisteredContentScripts(),
        )
      ).some((script) => script.id === "browser-mods-chatgpt-screenshot"),
      false,
    );
    const source = context.pages()[0];
    await source.goto(sourceUrl);
    const first = await context.newPage();
    await first.goto("https://chatgpt.com/c/before-alpha");
    await options
      .getByRole("button", { name: "Enable ChatGPT tab attachment" })
      .click();
    await options
      .getByRole("button", { name: "Turn off ChatGPT tab attachment" })
      .waitFor();
    await until(
      () =>
        worker.evaluate(() => chrome.scripting.getRegisteredContentScripts()),
      (scripts) =>
        scripts.some(
          (script) => script.id === "browser-mods-chatgpt-screenshot",
        ),
      "ChatGPT site script did not register.",
    );

    const second = await context.newPage();
    await second.goto("https://chatgpt.com/c/beta");
    let caller = await context.newPage();
    await caller.goto(extensionUrl + "/popup.html");
    const readActivity = () =>
      worker.evaluate(
        async (key) => (await chrome.storage.session.get(key))[key] ?? [],
        activityKey,
      );
    async function interact(page, conversation, edit = false) {
      const previous =
        (await readActivity()).find(
          (entry) => entry.conversation === conversation,
        )?.at ?? 0;
      await page.bringToFront();
      // Activation alone and synthetic input never qualify.
      const editor = page.getByRole("textbox");
      if (edit) {
        await editor.focus();
        await page.keyboard.insertText("Recent edit");
      } else await editor.click();
      return until(
        readActivity,
        (values) =>
          values[0]?.conversation === conversation && values[0].at > previous,
        "ChatGPT interaction was not recorded.",
      );
    }
    let previousCapture = 0;
    async function run() {
      // Chromium allows at most two captureVisibleTab calls per second.
      const delay = previousCapture + 550 - Date.now();
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      await source.bringToFront();
      previousCapture = Date.now();
      return caller.evaluate(
        (command) =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "run-command",
            command,
          }),
        command,
      );
    }
    async function paste() {
      await source.bringToFront();
      await source.evaluate(() => {
        window.pasted = null;
      });
      await source.getByRole("textbox").click();
      await source.keyboard.press("Control+V");
      await source.waitForFunction(() => window.pasted !== null);
      return source.evaluate(() => window.pasted);
    }
    async function plainClipboard() {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: new URL(sourceUrl).origin,
      });
      await source.bringToFront();
      await source.evaluate(() =>
        navigator.clipboard.writeText("keep this text"),
      );
    }

    await second.bringToFront();
    await second.evaluate(() =>
      document
        .querySelector("[contenteditable]")
        .dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })),
    );
    assert.deepEqual(await readActivity(), []);
    assert.deepEqual(await run(), { ok: false, code: "chatgpt_recent" });
    assert.ok((await paste()).pixels.length > 100);

    await first.evaluate(() => history.pushState({}, "", "/c/alpha"));
    const marker = first.locator("[data-above-composer-conversation-id]");
    await marker.evaluate((node) => {
      node.setAttribute(
        "data-above-composer-conversation-id",
        "chatgpt:stale-alpha",
      );
    });
    await first.bringToFront();
    await first.getByRole("textbox").click();
    assert.deepEqual(await run(), { ok: false, code: "chatgpt_recent" });
    assert.deepEqual(await first.evaluate(() => window.received), []);
    await marker.evaluate((node) => {
      node.setAttribute("data-above-composer-conversation-id", "chatgpt:alpha");
    });
    await interact(first, "alpha");
    assert.deepEqual(await run(), { ok: true });
    assert.equal(
      await worker.evaluate(
        async () =>
          (
            await chrome.tabs.query({ active: true, lastFocusedWindow: true })
          )[0].url,
      ),
      "https://chatgpt.com/c/alpha",
    );
    const firstImage = await first.evaluate(() => window.received[0]);
    assert.match(firstImage.name, /^browser-mods-.*\.png$/);
    const signature = (bytes) =>
      sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer();
    assert.deepEqual(
      await signature((await paste()).pixels),
      await signature(firstImage.pixels),
    );
    assert.equal(await first.getByRole("textbox").innerText(), "Unsent text");
    assert.equal(
      await first
        .locator("[data-composer-attachments] [data-filename]")
        .count(),
      2,
    );
    assert.equal(await first.evaluate(() => window.submits), 0);
    assert.deepEqual(await second.evaluate(() => window.received), []);

    await options.bringToFront();
    await copySwitch.click();
    await windowField.fill("5");
    await windowField.press("Enter");
    await until(
      () =>
        worker.evaluate(() =>
          chrome.storage.sync.get([
            "mods.ui.v1.chatgptActivitySeconds",
            "mods.ui.v1.chatgptCopyClipboard",
          ]),
        ),
      (prefs) =>
        prefs["mods.ui.v1.chatgptActivitySeconds"] === 5 &&
        prefs["mods.ui.v1.chatgptCopyClipboard"] === false,
      "ChatGPT screenshot settings did not save.",
    );
    await plainClipboard();
    await interact(second, "beta", true);
    await worker.evaluate(async (key) => {
      const records = (await chrome.storage.session.get(key))[key];
      await chrome.storage.session.set({
        [key]: records.filter((entry) => entry.conversation === "alpha"),
      });
    }, activityKey);
    assert.deepEqual(await run(), { ok: true });
    assert.equal((await paste()).text, "keep this text");
    assert.equal(await first.evaluate(() => window.received.length), 1);
    assert.equal(await second.evaluate(() => window.received.length), 1);
    assert.equal(await second.evaluate(() => window.submits), 0);

    await worker.evaluate(async (key) => {
      const records = (await chrome.storage.session.get(key))[key];
      await chrome.storage.session.set({
        [key]: records.filter((entry) => entry.conversation === "beta"),
      });
    }, activityKey);
    await second.evaluate(() => history.pushState({}, "", "/c/unvisited"));
    assert.deepEqual(await run(), { ok: false, code: "chatgpt_recent" });
    assert.ok((await paste()).pixels.length > 100);
    assert.equal(await second.evaluate(() => window.received.length), 1);
    await second.evaluate(() => history.replaceState({}, "", "/c/beta"));

    // Expire the live record as well as the worker's snapshot.
    await new Promise((resolve) => setTimeout(resolve, 5100));
    assert.deepEqual(await run(), { ok: false, code: "chatgpt_recent" });
    assert.ok((await paste()).pixels.length > 100);
    assert.equal(await second.evaluate(() => window.received.length), 1);

    await options.bringToFront();
    await windowField.fill("60");
    await windowField.press("Enter");
    await until(
      () =>
        worker.evaluate(() =>
          chrome.storage.sync.get("mods.ui.v1.chatgptActivitySeconds"),
        ),
      (prefs) => prefs["mods.ui.v1.chatgptActivitySeconds"] === 60,
      "ChatGPT activity window did not reset.",
    );
    await interact(second, "beta");
    await second.evaluate(() => {
      window.ignoreAttachment = true;
    });
    assert.deepEqual(await run(), { ok: false, code: "chatgpt_uncertain" });
    assert.ok((await paste()).pixels.length > 100);
    assert.equal(await first.evaluate(() => window.received.length), 1);
    assert.equal(await second.evaluate(() => window.received.length), 2);
    assert.equal(
      await worker.evaluate(() => chrome.action.getBadgeText({})),
      "!",
    );
    await caller.reload();
    await caller
      .getByRole("alert")
      .getByText(/attachment could not be confirmed/i)
      .waitFor();

    const registration = () =>
      worker.evaluate(() =>
        chrome.scripting.getRegisteredContentScripts({
          ids: ["browser-mods-chatgpt-screenshot"],
        }),
      );
    await worker.evaluate(() =>
      chrome.storage.sync.set({ "mods.ui.v1.disabled": ["Clipboard"] }),
    );
    await until(
      registration,
      (scripts) => scripts.length === 0,
      "Disabling Clipboard did not remove tracking.",
    );
    await until(
      readActivity,
      (records) => records.length === 0,
      "Disabling Clipboard did not clear activity.",
    );
    await worker.evaluate(() =>
      chrome.storage.sync.set({ "mods.ui.v1.disabled": [] }),
    );
    await until(
      registration,
      (scripts) => scripts.length === 1,
      "Enabling Clipboard did not restore opted-in tracking.",
    );

    await options.bringToFront();
    await options
      .getByRole("button", { name: "Turn off ChatGPT tab attachment" })
      .click();
    await until(
      registration,
      (scripts) => scripts.length === 0,
      "ChatGPT site script did not unregister.",
    );
    await until(
      readActivity,
      (records) => records.length === 0,
      "Turning off attachment did not clear activity.",
    );
    assert.deepEqual(await run(), { ok: false, code: "chatgpt_access" });
    assert.ok((await paste()).pixels.length > 100);
    await worker.evaluate(() =>
      chrome.storage.local.set({ "mods.chatgptScreenshot.desktop": true }),
    );
    assert.deepEqual(await run(), {
      ok: false,
      code:
        process.platform === "linux"
          ? "chatgpt_desktop_host"
          : "chatgpt_desktop_access",
    });
    assert.ok((await paste()).pixels.length > 100);
    const logs = await context.newPage();
    await logs.goto(extensionUrl + "/options.html");
    await logs
      .getByRole("navigation")
      .getByRole("link", { name: "Maintenance", exact: true })
      .click();
    await logs.getByRole("link", { name: "Logs", exact: true }).click();
    await logs.getByRole("heading", { name: "Logs", exact: true }).waitFor();
    const rows = logs.locator(".action-log li");
    await rows
      .getByText("ChatGPT browser attachment", { exact: true })
      .first()
      .waitFor();
    await rows.getByText("Screenshot command completed.").first().waitFor();
    await logs.getByRole("combobox", { name: "Level" }).click();
    await logs.getByRole("option", { name: "Errors only" }).click();
    assert.equal(
      await rows.getByText("Screenshot command completed.").count(),
      0,
    );
    await rows
      .getByText(
        process.platform === "linux"
          ? "chatgpt_desktop_host"
          : "chatgpt_desktop_access",
        { exact: true },
      )
      .first()
      .waitFor();
    await worker.evaluate(async () => {
      const key = "mods.actionLog.v1";
      const value = (await chrome.storage.local.get(key))[key];
      await chrome.storage.local.set({
        [key]: [
          {
            at: Date.now() - 8 * 86400000,
            action: "copy-url",
            level: "error",
            code: "clipboard_failed",
          },
          {
            at: Date.now(),
            action: "https://test.invalid",
            level: "error",
            code: "clipboard_failed",
          },
          ...value,
        ],
      });
    });
    await logs.reload();
    await logs
      .getByText("ChatGPT browser attachment", { exact: true })
      .first()
      .waitFor();
    assert.equal(
      await logs.getByText("clipboard_failed", { exact: true }).count(),
      0,
    );
    await logs.close();
    if (process.platform === "linux") {
      const requests = path.join(root, "native-requests.jsonl");
      const helper = path.join(root, "native-helper");
      const desktopAt = path.join(root, "desktop-at");
      const webEnabled = path.join(root, "web-keyboard-enabled");
      const nativeDestinations = path.join(root, "native-destinations.json");
      await fs.writeFile(
        helper,
        `#!${process.execPath}
const fs = require("node:fs");
let chunks = [];
process.stdin.on("data", chunk => {
  chunks.push(chunk);
  const data = Buffer.concat(chunks);
  if (data.length < 4 || data.length < 4 + data.readUInt32LE()) return;
  const request = JSON.parse(data.subarray(4).toString());
  fs.appendFileSync(${JSON.stringify(requests)}, JSON.stringify(request) + "\\n");
  const result = { ok: true, protocol: 2 };
  if (request.action === "chatgpt-recent")
    result.at = Number(fs.readFileSync(${JSON.stringify(desktopAt)}, "utf8"));
  if (request.action.startsWith("chatgpt-web-")) {
    if (!fs.existsSync(${JSON.stringify(webEnabled)})) {
      result.ok = false;
      result.code = "invalid_request";
    } else if (request.action === "chatgpt-web-focus") {
      result.window = "{11111111-2222-4333-8444-555555555555}";
    }
  }
  if (request.action === "terminal-candidates" || request.action === "chatgpt-desktop-candidates") {
    const file = ${JSON.stringify(nativeDestinations)};
    if (fs.existsSync(file)) {
      const routes = JSON.parse(fs.readFileSync(file, "utf8"));
      result.candidates = request.action === "terminal-candidates" ? routes.terminal : routes.desktop;
    }
  }
  if (request.action === "terminal-paste" && request.key !== "deliver") {
    result.ok = false;
    result.code = request.key === "ambiguous" ? "input_unavailable" : "target_unavailable";
  }
  const body = Buffer.from(JSON.stringify(result));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([size, body]), () => process.exit(0));
});`,
        { mode: 0o700 },
      );
      const hosts = path.join(root, "profile", "NativeMessagingHosts");
      await fs.mkdir(hosts, { recursive: true });
      await fs.writeFile(
        path.join(hosts, "com.doview.browser_mods.json"),
        JSON.stringify({
          name: "com.doview.browser_mods",
          description: "Screenshot test host",
          path: helper,
          type: "stdio",
          allowed_origins: [extensionUrl + "/"],
        }),
      );
      await worker.evaluate(() =>
        chrome.storage.local.remove("mods.chatgptScreenshot.desktop"),
      );
      const readAllRequests = async () =>
        (await fs.readFile(requests, "utf8").catch(() => ""))
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      const readRequests = async () =>
        (await readAllRequests()).filter(
          ({ action }) =>
            !["chatgpt-web-status", "chatgpt-desktop-candidates"].includes(
              action,
            ),
        );
      await until(
        readRequests,
        (messages) => messages[0]?.action === "chatgpt-untrack",
        "Clearing the desktop destination did not stop tracking.",
      );
      await options.bringToFront();
      const desktopSwitch = options.getByRole("checkbox", {
        name: /Paste into the ChatGPT desktop app/,
      });
      await desktopSwitch.click();
      await until(
        () => desktopSwitch.isChecked(),
        Boolean,
        "Desktop helper did not enable from Screenshots settings.",
      );
      await windowField.fill("42");
      await windowField.press("Enter");
      await until(
        () =>
          worker.evaluate(async () => {
            const key = "mods.ui.v1.chatgptActivitySeconds";
            return (await chrome.storage.sync.get(key))[key];
          }),
        (value) => value === 42,
        "Desktop activity window did not save.",
      );
      const nativeAt = Date.now();
      await fs.writeFile(desktopAt, String(nativeAt));
      assert.deepEqual(await run(), { ok: true });
      assert.ok((await paste()).pixels.length > 100);

      await options.bringToFront();
      await options
        .getByRole("button", { name: "Enable ChatGPT tab attachment" })
        .click();
      await until(
        registration,
        (scripts) => scripts.length === 1,
        "The browser destination did not start alongside the desktop destination.",
      );
      await fs.writeFile(desktopAt, "0");
      assert.deepEqual(await run(), {
        ok: false,
        code: "chatgpt_neither_recent",
      });
      await fs.writeFile(desktopAt, String(nativeAt));
      const previousBrowserCount = await first.evaluate(
        () => window.received.length,
      );
      await interact(first, "alpha");
      assert.deepEqual(await run(), { ok: true });
      assert.equal(
        await first.evaluate(() => window.received.length),
        previousBrowserCount + 1,
      );

      const newerDesktopAt = Date.now();
      await fs.writeFile(desktopAt, String(newerDesktopAt));
      assert.deepEqual(await run(), { ok: true });
      assert.equal(
        await first.evaluate(() => window.received.length),
        previousBrowserCount + 1,
      );
      await options.bringToFront();
      await desktopSwitch.click();
      await until(
        () => desktopSwitch.isChecked(),
        (checked) => !checked,
        "Desktop helper did not disable from Screenshots settings.",
      );
      const messages = await until(
        readRequests,
        (messages) => messages.length >= 10,
        "The desktop tracking lifecycle did not finish.",
      );
      assert.deepEqual(
        messages.map(({ action }) => action),
        [
          "chatgpt-untrack",
          "chatgpt-status",
          "chatgpt-track",
          "chatgpt-recent",
          "chatgpt-paste",
          "chatgpt-recent",
          "chatgpt-recent",
          "chatgpt-recent",
          "chatgpt-paste",
          "chatgpt-untrack",
        ],
      );
      for (const [index, at] of [
        [4, nativeAt],
        [8, newerDesktopAt],
      ]) {
        const { expiresAt, ...request } = messages[index];
        assert.ok(Number.isSafeInteger(expiresAt));
        assert.deepEqual(request, {
          action: "chatgpt-paste",
          seconds: 42,
          expectedAt: at,
        });
      }
      await fs.writeFile(webEnabled, "");
      await worker.evaluate(() =>
        chrome.storage.sync.set({ "mods.ui.v1.chatgptCopyClipboard": true }),
      );
      const keyboardChat = await context.newPage();
      await keyboardChat.goto("https://chatgpt.com/c/keyboard");
      await keyboardChat.evaluate(() => {
        document.querySelector("form").remove();
        document.addEventListener("paste", (event) => {
          window.received.push({
            trusted: event.isTrusted,
            type: event.clipboardData.files[0]?.type,
          });
        });
      });
      await keyboardChat.bringToFront();
      const outcome = run();
      const webPaste = await until(
        async () =>
          (await readAllRequests()).find(
            ({ action }) => action === "chatgpt-web-paste",
          ),
        Boolean,
        "The recently active ChatGPT tab did not request keyboard paste.",
      );
      assert.equal(webPaste.window, "{11111111-2222-4333-8444-555555555555}");
      assert.ok(Number.isSafeInteger(webPaste.expiresAt));
      assert.equal(
        await keyboardChat.evaluate(() => document.hasFocus()),
        true,
      );
      await keyboardChat.keyboard.press("Control+V");
      assert.deepEqual(await outcome, { ok: true });
      assert.deepEqual(await keyboardChat.evaluate(() => window.received), [
        { trusted: true, type: "image/png" },
      ]);
      assert.deepEqual(await run(), {
        ok: false,
        code: "chatgpt_browser_keyboard",
      });
      assert.ok((await paste()).pixels.length > 100);
      await keyboardChat.close();
      await fs.unlink(webEnabled);
      await worker.evaluate(() =>
        chrome.storage.local.set({ "mods.chatgptScreenshot.terminal": true }),
      );
      let stamp = Date.now();
      await fs.writeFile(
        nativeDestinations,
        JSON.stringify({
          desktop: [],
          terminal: [
            { key: "gone", at: stamp },
            { key: "deliver", at: stamp - 1 },
          ],
        }),
      );
      assert.deepEqual(await run(), { ok: true });
      const sent = async () =>
        (await readAllRequests())
          .filter(({ action }) => action === "terminal-paste")
          .map(({ key }) => key);
      assert.deepEqual(await sent(), ["gone", "deliver"]);
      stamp = Date.now();
      await fs.writeFile(
        nativeDestinations,
        JSON.stringify({
          desktop: [],
          terminal: [
            { key: "ambiguous", at: stamp },
            { key: "deliver", at: stamp - 1 },
          ],
        }),
      );
      assert.deepEqual(await run(), {
        ok: false,
        code: "terminal_paste_uncertain",
      });
      assert.deepEqual(await sent(), ["gone", "deliver", "ambiguous"]);
      await fs.unlink(nativeDestinations);
      await worker.evaluate(() =>
        chrome.storage.local.remove("mods.chatgptScreenshot.terminal"),
      );

      await worker.evaluate(() =>
        chrome.storage.sync.set({ "mods.ui.v1.chatgptCopyClipboard": false }),
      );
    }
    // Reload a newer package while the ChatGPT tab stays open.
    const manager = await context.newPage();
    await manager.goto("chrome://extensions/");
    await manager.evaluate(() =>
      chrome.developerPrivate.updateProfileConfiguration({
        inDeveloperMode: true,
      }),
    );
    await manager.close();
    const version = manifest.version.split(".").map(Number);
    version[version.length - 1]++;
    manifest.version = version.join(".");
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
    const optionsClosed = options.waitForEvent("close");
    await options.evaluate(() => {
      setTimeout(() => chrome.runtime.reload(), 100);
    });
    await optionsClosed;
    caller = await context.newPage();
    for (let attempt = 0; ; attempt++) {
      try {
        await caller.goto(extensionUrl + "/popup.html");
        break;
      } catch (error) {
        if (attempt === 30 || !String(error).includes("ERR_BLOCKED_BY_CLIENT"))
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    worker = caller;
    assert.equal(
      await caller.evaluate(() => chrome.runtime.getManifest().version),
      manifest.version,
    );
    await until(
      registration,
      (scripts) => scripts.length === 1,
      "ChatGPT registration did not survive the reload.",
    );
    const before = await first.evaluate(() => window.received.length);
    await interact(first, "alpha");
    assert.deepEqual(await run(), { ok: true });
    assert.equal(
      await first.evaluate(() => window.received.length),
      before + 1,
    );
    // The loaded composer can confirm its own trusted activity if the worker
    // does not have the activity message in session storage.
    await worker.evaluate(
      (key) => chrome.storage.session.remove(key),
      activityKey,
    );
    assert.deepEqual(await run(), { ok: true });
    assert.equal(
      await first.evaluate(() => window.received.length),
      before + 2,
    );

    const local = await context.newPage();
    await local.goto("https://chatgpt.com/c/local-draft");
    await local.evaluate(() => {
      const form = document.querySelector("form");
      form.setAttribute("data-chatgpt-composer", "");
      const marker = form.querySelector(
        "[data-above-composer-conversation-id]",
      );
      marker.setAttribute(
        "data-above-composer-conversation-id",
        "chatgpt:local-chatgpt:11111111-2222-4333-8444-555555555555",
      );
      const outside = document.createElement("button");
      outside.textContent = "Outside the composer";
      document.body.append(outside);
    });
    await local.bringToFront();
    await local.getByRole("button", { name: "Outside the composer" }).click();
    await until(
      readActivity,
      (records) => records[0]?.conversation === "local-draft",
      "Activity outside the local draft composer did not count.",
    );
    assert.deepEqual(await run(), { ok: true });
    assert.equal(await local.evaluate(() => window.received.length), 1);
    assert.equal(await local.evaluate(() => window.submits), 0);

    // The page stayed on the same URL, but Chrome must not paste into a new
    // local draft using earlier activity from the previous draft.
    await local.evaluate(() => {
      document
        .querySelector("[data-above-composer-conversation-id]")
        .setAttribute(
          "data-above-composer-conversation-id",
          "chatgpt:local-chatgpt:11111111-2222-4333-8444-555555555556",
        );
    });
    assert.deepEqual(await run(), { ok: false, code: "chatgpt_recent" });
    assert.equal(await local.evaluate(() => window.received.length), 1);

    console.log(
      "PASS ChatGPT screenshot browser attachment, clipboard fallback, and desktop helper handoff",
    );
  } finally {
    await context?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
