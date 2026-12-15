const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { stopWorker } = require("./browser-worker.cjs");
const {
  createECDH,
  createHash,
  hkdfSync,
  createCipheriv,
  randomUUID,
} = require("node:crypto");

function identity(publicKey) {
  const digest = createHash("sha256").update(publicKey).digest();
  digest[6] = (digest[6] & 15) | 64;
  digest[8] = (digest[8] & 63) | 128;
  return digest
    .subarray(0, 16)
    .toString("hex")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/, "$1-$2-$3-$4-$5");
}

function snapshot(point, device, corrupt) {
  const now = Math.floor(Date.now() / 1000);
  const expires = now + 600;
  const peer = createECDH("prime256v1");
  const public_key = peer.generateKeys().toString("base64url");
  const uuidBytes = (id) => Buffer.from(id.replaceAll("-", ""), "hex");
  const derive = (key, id, info) =>
    hkdfSync("sha256", key, uuidBytes(id), info, 32);
  const key = derive(peer.computeSecret(point), device, "mods/browser/v1");
  const id = randomUUID();
  const cipher = createCipheriv(
    "aes-256-gcm",
    derive(key, id, "mods/preferences/v1/payload"),
    Buffer.alloc(12),
  );
  cipher.setAAD(
    Buffer.from(["mods/preferences/v1", device, id, expires].join("\n")),
  );
  const body = JSON.stringify({
    created_at: now,
    settings: {
      favorites: ["screenshot-tools", "clipboard"],
      models: { fast: "luna" },
    },
  });
  const data = Buffer.concat([
    cipher.update(body),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  if (corrupt) data[3] ^= 128;
  return {
    ok: true,
    device_id: device,
    public_key,
    envelope: {
      version: 1,
      id,
      ciphertext: data.toString("base64url"),
      expires_at: expires,
    },
  };
}

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mods-connection-"));
  const extension = path.resolve(
    process.env.SHORTCUTS_TEST_EXTENSION ?? ".output/chrome-mv3",
  );
  let context;
  try {
    const calls = [];
    let mode = "new";
    const errors = [];
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      args: [
        "--disable-extensions-except=" + extension,
        "--load-extension=" + extension,
        "--host-resolver-rules=MAP * ~NOTFOUND",
      ],
    });
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction("desktopFixture", (host, data) => {
      assert.equal(host, "com.doview.browser_mods");
      assert.equal(data.protocol, 1);
      calls.push(data.action);
      if (mode === "offline") return { ok: false, code: "desktop_unavailable" };
      if (data.action === "mods-provider-status")
        return {
          ok: true,
          configured: true,
          allowed: true,
          provider: "openai",
          model: "test-model",
          choices: [
            {
              provider: "openai",
              name: "Studio",
              model: "luna",
              selection: "luna",
              reasoning: ["none", "low"],
              tiers: ["default", "fast"],
            },
          ],
        };
      assert.deepEqual(Object.keys(data).sort(), [
        "action",
        "protocol",
        "public_key",
      ]);
      const point = Buffer.from(data.public_key, "base64url");
      const device = identity(point);
      if (data.action === "mods-device-status")
        return {
          ok: true,
          device_id: device,
          scopes: mode === "new" ? [] : ["favorites", "models"],
        };
      assert.equal(data.action, "mods-preferences");
      return snapshot(point, device, mode === "corrupt");
    });
    await page.addInitScript(() => {
      chrome.permissions.request = async (args) =>
        Boolean(
          window.allowDesktop && args.permissions?.[0] === "nativeMessaging",
        );
      const contains = chrome.permissions.contains.bind(chrome.permissions);
      chrome.permissions.contains = (args) =>
        args.permissions?.[0] === "nativeMessaging"
          ? Promise.resolve(Boolean(window.allowDesktop))
          : contains(args);
      chrome.runtime.sendNativeMessage = (host, data) =>
        window.desktopFixture(host, data);
    });
    await page.goto("chrome-extension://" + id + "/options.html");
    const nav = page.getByRole("navigation", { name: "Options sections" });
    await nav.getByRole("link", { name: "Maintenance" }).click();
    await page
      .getByRole("main")
      .getByRole("link", { name: "Desktop Mods", exact: true })
      .click();
    const view = page.locator("#desktop-connection");
    const button = (name) => view.getByRole("button", { name, exact: true });
    const status = (expr) =>
      view.getByRole("status").filter({ hasText: expr }).waitFor();
    const initial = button("Check Desktop Mods");
    await initial.waitFor();
    await page.waitForFunction(
      () => !document.querySelector("#desktop-connection button")?.disabled,
    );
    assert.deepEqual(calls, []);
    await initial.focus();
    await page.keyboard.press("Enter");
    await status(/Access declined/);
    assert.deepEqual(calls, []);
    await page.evaluate(() => {
      window.allowDesktop = true;
    });
    mode = "offline";
    await initial.click();
    await status(/unavailable/);
    mode = "new";
    await button("Check again").click();
    const code = view.locator("code");
    await code.waitFor();
    const first = await code.innerText();
    const explanations = () =>
      view.getByRole("link", { name: "Page Scripts explanations" }).click();
    const connection = () =>
      page.evaluate(() => {
        location.hash = "Desktop%20Mods";
      });
    await explanations();
    await view.locator("#desktop-explanations").waitFor();
    await initial.click();
    await button("Use Desktop for explanations").click();
    await status(/enabled/);
    await view.getByLabel("Provider and model").selectOption("luna");
    await view.getByLabel("Reasoning effort").selectOption("low");
    await view.getByLabel("Service tier").selectOption("fast");
    await button("Use selected model").click();
    await status(/Saved for this profile/);
    const monitor = await stopWorker(context, page, id);
    try {
      await page.reload();
      await button("Use standalone provider").waitFor();
      await page.evaluate(() => {
        window.allowDesktop = true;
      });
      await connection();
      await view.locator("#desktop-preferences").waitFor();
      mode = "corrupt";
      await initial.click();
      await code.waitFor();
      assert.equal(await code.innerText(), first);
      await button("Review preferences").click();
      await status(/could not verify/i);
      assert.equal(await button("Save suggestions").count(), 0);
      mode = "trusted";
      await button("Review preferences").click();
      await button("Save suggestions").waitFor();
      await page.setViewportSize({ width: 420, height: 780 });
      assert.ok(
        await view.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      if (process.env.MODS_REVIEW)
        await page.screenshot({
          path: path.join(process.env.MODS_REVIEW, "browser-review.png"),
          fullPage: true,
        });
      await button("Save suggestions").click();
      await status(/saved on this device/);
    } finally {
      await monitor.close();
    }
    const sync = await page.evaluate(async () =>
      Object.keys(await chrome.storage.sync.get(null)),
    );
    assert.equal(
      sync.some((key) => key.startsWith("mods.device.")),
      false,
    );
    await button("Add to toolbar").click();
    await status(/Added to the toolbar/);
    await page.reload();
    await explanations();
    await button("Use standalone provider").click();
    await status(/standalone provider/);
    await connection();
    await button("Forget connection").click();
    await button("Confirm removal").click();
    await status(/forgotten/);
    await page.evaluate(() => {
      window.allowDesktop = true;
    });
    await initial.click();
    await code.waitFor();
    assert.notEqual(await code.innerText(), first);
    assert.deepEqual(errors, []);
    console.log(
      "PASS Desktop grants, keyboard, worker suspension, authenticated preview, toolbar opt-in and disconnection",
    );
  } finally {
    await context?.close();
    await fs.rm(profile, { force: true, recursive: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
