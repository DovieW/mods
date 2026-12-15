const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const profile = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-domain-warning-"),
  );
  const extension = path.join(profile, "extension");
  const server = http.createServer((_request, response) =>
    response.end("<title>Local fixture</title>"),
  );
  let context;
  try {
    const packaged =
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3";
    await fs.cp(packaged, extension, { recursive: true });
    const manifestPath = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    // Simulate the optional site access grant in this disposable profile.
    manifest.host_permissions = manifest.optional_host_permissions.filter(
      (origin) => origin !== "<all_urls>",
    );
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const address = (host, suffix = "/") =>
      new URL(`http://${host}:${port}${suffix}`).href;
    const ascii = address("ordinary.test", "/path/xn--example?word=%C3%A9");
    const idn = address("xn--mnchen-3ya.test", "/article?q=%C3%A9#section");
    const sibling = address("sub.xn--mnchen-3ya.test");
    const tld = address("ordinary.xn--p1ai");

    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        "--no-proxy-server",
        "--host-resolver-rules=MAP * 127.0.0.1",
      ],
    });
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const extensionOrigin = "chrome-extension://" + new URL(worker.url()).host;
    const options = await context.newPage();
    await options.goto(
      extensionOrigin + "/options.html#Unicode%20domain%20warning",
    );
    const toggle = options.getByRole("checkbox", {
      name: "Enable Unicode domain warnings",
    });
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");

    const page = await context.newPage();
    const navigate = (url) =>
      page.evaluate((destination) => {
        location.href = destination;
      }, url);
    const expectWarning = async (url) => {
      await navigate(url);
      await page.waitForURL(
        (current) => current.pathname === "/unicode-warning.html",
      );
      await page
        .getByRole("button", { name: "Continue for this session" })
        .waitFor();
    };
    await page.goto(idn);
    await page
      .getByRole("heading", { name: "Unicode in this hostname" })
      .waitFor({ state: "hidden" });
    await toggle.click();
    await options.waitForFunction(
      () =>
        document
          .querySelector('[role="checkbox"]')
          ?.getAttribute("aria-checked") === "true",
    );
    await page.reload({ waitUntil: "commit" });
    await page.waitForURL(
      (current) => current.pathname === "/unicode-warning.html",
    );
    await page
      .getByRole("button", { name: "Continue for this session" })
      .waitFor();
    await page.goto(ascii);
    assert.equal(page.url(), ascii);
    await expectWarning(idn);
    await page.getByText("münchen", { exact: true }).waitFor();
    await page.getByText("xn--mnchen-3ya.test", { exact: true }).waitFor();
    assert.equal(await page.locator("mark").textContent(), "münchen");
    assert.ok(!page.url().includes("article"));

    const forged = await context.newPage();
    await forged.goto(page.url());
    await forged
      .getByRole("alert")
      .getByText("This warning is no longer active.")
      .waitFor();
    assert.equal(
      await forged
        .getByRole("button", { name: "Always allow this hostname" })
        .count(),
      0,
    );
    await forged.close();

    await page.getByRole("button", { name: "Go back" }).click();
    await page.waitForURL(ascii);
    await expectWarning(idn);
    await page
      .getByRole("button", { name: "Continue for this session" })
      .click();
    await page.waitForURL(idn);
    await page.goto(ascii);
    await page.goto(idn);
    assert.equal(page.url(), idn);
    await expectWarning(sibling);
    await page
      .getByRole("button", { name: "Always allow this hostname" })
      .click();
    await page.waitForURL(sibling);
    const removeHost = options.getByRole("button", {
      name: "Remove sub.xn--mnchen-3ya.test",
    });
    await removeHost.waitFor();
    await page.goto(ascii);
    await page.goto(sibling, { waitUntil: "networkidle" });
    assert.equal(page.url(), sibling);

    await expectWarning(tld);
    await page.locator("mark").getByText("рф", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Go back" }).click();
    await page.waitForURL(sibling);
    const ignored = options.getByRole("textbox", {
      name: "Ignored Unicode characters",
    });
    await ignored.fill("рф");
    await options.getByRole("button", { name: "Save characters" }).click();
    await options.getByRole("button", { name: "Save characters" }).waitFor();
    await options.waitForFunction(async () => {
      const key = "mods.domainWarning.v1";
      return (
        (await chrome.storage.sync.get(key))[key]?.ignoredCharacters === "рф"
      );
    });
    await page.goto(tld);
    assert.equal(page.url(), tld);
    await removeHost.click();
    await removeHost.waitFor({ state: "detached" });
    await expectWarning(sibling);
    console.log(
      "PASS Unicode domain warning opt-in, tab-bound warning, back, session and exact-host exceptions, TLDs, and ignored characters",
    );
  } finally {
    await context?.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
