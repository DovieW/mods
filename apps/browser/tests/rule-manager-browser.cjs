const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mods-manager-"));
  const extension = path.resolve(
    process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
  );
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    ignoreDefaultArgs: ["--hide-scrollbars"],
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;
    const commandCount = await worker.evaluate(
      () =>
        Object.keys(chrome.runtime.getManifest().commands).filter(
          (name) => !name.startsWith("_"),
        ).length,
    );
    const base = `chrome-extension://${id}/`;
    assert.ok(commandCount > 0);
    const p = await context.newPage();
    p.setDefaultTimeout(12000);
    p.on("pageerror", console.error);
    p.on("console", (x) => {
      if (x.type() === "error") console.error(x.text());
    });
    await worker.evaluate(async () => {
      const s = {
        scope: "domain",
        source: "example.com",
        subdomains: true,
        enabled: true,
        exceptions: [],
      };
      const id = () => crypto.randomUUID();
      await chrome.storage.local.set({
        "mods.pinRules.v1": [
          { ...s, id: id(), onLoad: true, onActivate: true },
        ],
        "mods.pageRules.v1": [
          {
            ...s,
            id: id(),
            action: "hide-images",
            name: "Hide photos",
            detail: "",
          },
        ],
        "mods.urlRules.v1": [
          { ...s, id: id(), kind: "title", title: "Workspace" },
        ],
        "mods.autoDark.learned": Array.from(
          { length: 10000 },
          (_, i) => "test" + i + ".example.org",
        ),
      });
    });
    await p.goto(base + "options.html#Rules");
    await p.locator(".rule-rows li").first().waitFor();
    const search = p.getByLabel("Filter rules");
    const list = p.locator(".rule-rows li");
    assert.equal(await list.count(), 25);
    await p.getByRole("button", { name: "Next", exact: true }).click();
    await p.getByText("26–50", { exact: false }).waitFor();
    await search.fill("https://www.example.com/a");
    const row = list.filter({ hasText: "Pin rules" });
    await row.getByText("Disable").click();
    await row.getByText("Enable").waitFor();
    await row.getByText("Duplicate").click();
    await p.getByText("New pin rule").waitFor();
    assert.equal(
      await p.getByLabel("Matching domain").inputValue(),
      "example.com",
    );
    await p.goBack();
    await list.first().waitFor();
    await p.getByRole("combobox", { name: "Match", exact: true }).click();
    await p.getByRole("option", { name: "Wildcard" }).click();
    await search.fill("test99*.example.org");
    await p.getByText("1–25 of 111").waitFor();
    await p.getByRole("combobox", { name: "Match", exact: true }).click();
    await p.getByRole("option", { name: "Regex" }).click();
    await search.fill("[");
    await p.getByText("Invalid regular expression.").waitFor();
    await search.fill("^test98[0-9]\\.example");
    await p.getByText("1–10 of 10", { exact: true }).waitFor();
    await p.getByRole("button", { name: "Clear filters" }).click();
    await row.getByText("Edit", { exact: true }).click();
    await p.getByText("Edit pin rule", { exact: true }).waitFor();
    await p.goBack();
    await list.first().waitFor();
    await row.getByText("Remove").click();
    await row.getByText("Cancel").click();
    await row.getByText("Remove").click();
    await row.getByText("Confirm removal").click();
    await row.waitFor({ state: "detached" });
    await p.getByRole("link", { name: "New rule", exact: true }).click();
    await p.locator("form#create-rule-redirect").waitFor();
    console.log(
      "PASS Rules manager, 10,000 learned sites, filters, actions and unsaved copies",
    );
  } finally {
    await context.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})();
