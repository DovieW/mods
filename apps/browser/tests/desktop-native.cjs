// Linux cross-product smoke test with an isolated Chromium profile and real packaged Desktop host.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const { generateKeyPairSync, createHash, sign } = require("node:crypto");

// Simulate a trusted config checkout. No real profiles, keys or network access.
async function publish(home, revision, keys) {
  const target = path.join(home, "repos/mods-config/routines/published");
  await fs.mkdir(target, { recursive: true });
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" });
  for (const platform of ["android", "browser", "desktop", "obsidian"]) {
    const routines =
      platform === "browser"
        ? [
            {
              id: "published",
              version: 1,
              name: "Published test " + revision,
              platform,
              steps: [{ delayMs: 100 }],
            },
          ]
        : [];
    const data = Buffer.from(
      JSON.stringify({ version: 1, platform, revision, routines }),
    );
    await fs.writeFile(
      path.join(target, platform + ".json"),
      JSON.stringify({
        payload: data.toString("base64"),
        publicKey: publicKey.toString("base64"),
        signature: sign("sha256", data, keys.privateKey).toString("base64"),
      }),
    );
  }
  return createHash("sha256").update(publicKey).digest("hex");
}
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

(async () => {
  assert.equal(process.platform, "linux");
  const desktop = path.resolve(process.argv[2]);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "mods-real-host-"));
  const config = path.join(home, ".config");
  const env = {
    HOME: home,
    LANG: "C.UTF-8",
    PATH: process.env.PATH,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: path.join(home, ".local/share"),
    XDG_RUNTIME_DIR: home,
    DBUS_SESSION_BUS_ADDRESS: "unix:path=" + home + "/empty",
  };
  const userData = path.join(config, "chromium");
  const extension = path.join(home, "extension");
  const run = (...args) =>
    JSON.parse(
      execFileSync(path.join(desktop, "mods"), [...args, "--json"], {
        env,
        cwd: home,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10000,
        encoding: "utf8",
      }),
    );
  let browser;
  try {
    // Grant only native messaging for this fixture, without changing any signed or installed manifest.
    await fs.cp(".output/chrome-mv3", extension, { recursive: true });
    const manifestFile = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
    assert.ok(manifest.optional_permissions.includes("nativeMessaging"));
    manifest.permissions.push("nativeMessaging");
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (entry) => entry !== "nativeMessaging",
    );
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
    browser = await chromium.launchPersistentContext(userData, {
      env,
      channel: "chromium",
      headless: true,
      args: [
        "--disable-extensions-except=" + extension,
        "--load-extension=" + extension,
        "--host-resolver-rules=MAP * ~NOTFOUND",
      ],
    });
    const worker =
      browser.serviceWorkers()[0] ??
      (await browser.waitForEvent("serviceworker"));
    const origin = "chrome-extension://" + new URL(worker.url()).host + "/";
    const registration = {
      name: "com.doview.browser_mods",
      description: "Isolated Mods native host",
      path: path.join(desktop, "desktop-mods"),
      type: "stdio",
      allowed_origins: [origin],
    };
    for (const folder of [
      userData,
      path.join(config, "google-chrome"),
      path.join(config, "chromium-headless-shell"),
    ]) {
      const directory = path.join(folder, "NativeMessagingHosts");
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(
        path.join(directory, registration.name + ".json"),
        JSON.stringify(registration),
      );
    }
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(origin + "options.html#Desktop%20Mods");
    const view = page.locator("#desktop-connection");
    const button = (name) => view.getByRole("button", { name, exact: true });
    await button("Check Desktop Mods").click();
    await view
      .locator("code")
      .waitFor()
      .catch(async () => {
        throw Error(
          "Native host unavailable. " +
            (await view.getByRole("status").textContent()),
        );
      });
    const id = await view.locator("code").innerText();
    assert.match(id, /^[a-f0-9-]{36}$/);
    assert.equal(await button("Review preferences").count(), 0);
    run(
      "devices",
      "trust",
      "--name",
      "Test browser",
      "--allow",
      "preferences",
      "--scope",
      "models",
      "--browser",
      id,
    );
    await button("Check again").click();
    await button("Review preferences").click();
    await button("Save suggestions").waitFor();
    await view.getByText("Incoming suggestions").waitFor();
    assert.ok(await view.locator(".desktop-preview dl dd").count());
    assert.doesNotMatch(
      await view.locator(".desktop-preview").innerText(),
      /Desktop appearance|Desktop favorites|https?:\/\//,
    );
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fingerprint = await publish(home, 17, keys);
    assert.equal(run("routines", "trust", fingerprint).status, "applied");
    const routines = await browser.newPage();
    routines.setDefaultTimeout(12000);
    await routines.goto(origin + "options.html#Routines");
    const panel = routines.locator(".routine-panel");
    const choose = (name) =>
      panel.getByRole("button", { name, exact: true }).click();
    await choose("Connect Desktop Mods");
    await panel.getByText(id, { exact: true }).waitFor();
    // Preference access alone never grants access to a routine library.
    await choose("Check for routines");
    const denied = panel.getByText(
      /Check your Desktop connection and the Routines grant/,
    );
    await denied.waitFor();
    assert.equal(run("routines", "share", id).shared, true);
    await choose("Check for routines");
    await panel.getByText(fingerprint, { exact: true }).waitFor();
    await choose("Trust publisher");
    await panel.getByText(/Revision 17 · Updates/).waitFor();
    await publish(home, 18, keys);
    assert.equal(run("routines", "trust", fingerprint).status, "applied");
    await choose("Refresh");
    await panel.getByText(/Revision 18 · Updates/).waitFor();
    run("routines", "unshare", id);
    await choose("Refresh");
    await denied.waitFor();
    await panel.getByText(/Revision 18 · Updates/).waitFor();
    assert.equal(run("routines", "share", id).shared, true);
    run("devices", "revoke", "--device", id);
    assert.equal(run("routines", "status").access[id], undefined);
    await choose("Refresh");
    await denied.waitFor();
    await panel.getByText(/Revision 18 · Updates/).waitFor();
    await routines.close();
    await button("Save suggestions").click();
    await view
      .getByRole("status")
      .filter({ hasText: /stale or access changed/ })
      .waitFor();
    await button("Check again").click();
    await view.locator("code").waitFor();
    assert.equal(await button("Review preferences").count(), 0);
    console.log(
      "PASS real Chrome native messaging, Desktop CLI approval, scoped P-256 decryption and revocation during preview",
    );
  } finally {
    await browser?.close();
    await fs.rm(home, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
