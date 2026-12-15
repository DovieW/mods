const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync } = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { actionPopup } = require("./action-popup.cjs");

(async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "mods-mono-root-"));
  const extension = path.join(temporary, "extension");
  const server = http.createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<title>Tab audio fixture</title><button>Play fixture tone</button>
      <script>
        let audio;
        document.querySelector("button").onclick = async () => {
          audio = new AudioContext();
          const tone = audio.createOscillator();
          tone.connect(new GainNode(audio, {gain: 0.03}))
            .connect(new StereoPannerNode(audio, {pan: -1})).connect(audio.destination);
          tone.start();
          await audio.resume();
          document.body.dataset.playing = "yes";
        };
      </script>`);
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
    metadata.optional_permissions = metadata.optional_permissions.filter(
      (key) => !["tabCapture", "contextMenus"].includes(key),
    );
    metadata.permissions.push("tabCapture", "contextMenus");
    // Chromium test allowlisting is scoped to this temporary extension
    // because the API-opened toolbar popup does not grant activeTab.
    const { publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "der" },
      privateKeyEncoding: { type: "pkcs8", format: "der" },
    });
    metadata.key = publicKey.toString("base64");
    const id = createHash("sha256")
      .update(publicKey)
      .digest("hex")
      .slice(0, 32)
      .replace(/./g, (hex) => String.fromCharCode(97 + parseInt(hex, 16)));

    await fs.writeFile(manifest, JSON.stringify(metadata));
    context = await chromium.launchPersistentContext(
      path.join(temporary, "profile"),
      {
        channel: "chromium",
        headless: true,
        viewport: { width: 1200, height: 800 },
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
          "--autoplay-policy=no-user-gesture-required",
          `--allowlisted-extension-id=${id}`,
        ],
      },
    );
    context.setDefaultTimeout(8000);
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const origin = `chrome-extension://${new URL(worker.url()).host}`;
    const options = await context.newPage();
    await options.goto(origin + "/options.html#Copy%20root%20domain");
    await options
      .getByRole("checkbox", {
        name: "Show Copy Root Domain when I right-click a link",
      })
      .click();
    await options
      .getByRole("checkbox", {
        name: "Show Copy Root Domain when I right-click a link",
      })
      .waitFor({ state: "visible" });
    await worker.evaluate(() =>
      chrome.storage.sync.set({
        "mods.ui.v1.popupItems": ["toggle-tab-mono", "copy-url"],
      }),
    );
    const page = await context.newPage();
    await page.goto(base);
    await page.getByRole("button", { name: "Play fixture tone" }).click();
    await page.locator('body[data-playing="yes"]').waitFor();

    const clickPopup = await actionPopup(page, worker);
    await clickPopup("Toggle mono audio for the current tab");
    const mono = (
      await worker.evaluate(() => chrome.tabCapture.getCapturedTabs())
    ).some((row) => row.status === "active");
    assert(mono);
    await context.grantPermissions(["clipboard-read"], { origin: base });
    await clickPopup("Copy links");
    assert(
      (await worker.evaluate(() => chrome.tabCapture.getCapturedTabs())).some(
        (row) => row.status === "active",
      ),
    );
    const copied = await worker.evaluate(async () => {
      await chrome.contextMenus.update("mods-copy-root-domain", {
        title: "Copy Root Domain",
      });
      return chrome.runtime.sendMessage({
        target: "offscreen",
        type: "copy-root-domain",
        url: "https://docs.example.co.uk/page",
      });
    });
    assert.deepEqual(copied, { ok: true });
    await page.bringToFront();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      "example.co.uk",
    );
    await clickPopup("Toggle mono audio for the current tab");
    assert(
      !(await worker.evaluate(() => chrome.tabCapture.getCapturedTabs())).some(
        (row) => row.status === "active",
      ),
    );
    console.log(
      "Mono start and restoration passed. Copy Root Domain shared the offscreen document with running audio.",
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
