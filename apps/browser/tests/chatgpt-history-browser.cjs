const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { chromium } = require("playwright");

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "chat-history-"));
  let context;
  try {
    const extension = path.join(root, "extension");
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    const file = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    manifest.host_permissions = ["https://chatgpt.com/*"];
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (x) => x !== "history",
    );
    manifest.permissions.push("history");
    await fs.writeFile(file, JSON.stringify(manifest));
    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        args: [
          "--disable-extensions-except=" + extension,
          "--load-extension=" + extension,
        ],
      },
    );
    context.setDefaultTimeout(6000);
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const base = "chrome-extension://" + new URL(worker.url()).host + "/";
    await context.route("https://chatgpt.com/**", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: '<title>Winter holiday</title><nav><a href="/g/g-p-abc/project">Planning</a><a id="chat" href="/g/g-p-abc/c/one?private=yes">Winter holiday</a><a href="/c/two">Other item</a></nav><article data-message-author-role="user"><a href="/c/private">Private message text</a></article>',
      }),
    );
    const chat = await context.newPage();
    await chat.goto("https://chatgpt.com/c/one");
    const page = await context.newPage();
    page.on("pageerror", (e) => console.error(e));
    await page.setViewportSize({ width: 365, height: 710 });
    await page.goto(base + "chatgpt-history.html");
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).first();
    const input = page.getByRole("searchbox");
    try {
      await page.getByText("Collect ChatGPT links").click();
      await page.locator("article").nth(2).waitFor();
      assert.equal(await page.locator("article").count(), 3);
      await chat
        .locator("#chat")
        .evaluate((el) => (el.textContent = "Snow train"));
      await page.getByText("Snow train", { exact: true }).waitFor();
      await input.fill("holiday");
      await button("Pin").click();
      await button("Unpin").waitFor();
      page.once("dialog", (d) => d.accept("Favorites"));
      await button("Move to folder").click();
      await page.getByText(/Planning · Favorites/).waitFor();
      await input.fill("vacation");
      assert.equal(await page.locator("article").count(), 0);
      await page.locator("summary").first().click();
      await page.getByText("Include related words").click();
      await page.getByText("Snow train", { exact: true }).waitFor();
      await input.fill("");
      await button("Projects").click();
      await button("Browse project chats").click();
      await page.getByText("Snow train", { exact: true }).waitFor();
      assert.equal(await page.locator("article").count(), 1);
      await page.reload();
      await button("Unpin").waitFor();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (process.env.HISTORY_SCREEN)
        await page.screenshot({ path: process.env.HISTORY_SCREEN });
      await page.getByText("Collect ChatGPT links").click();
      await page.waitForFunction(
        async () =>
          !(await chrome.scripting.getRegisteredContentScripts()).some(
            (s) => s.id === "mods-chat-history",
          ),
      );
      await chat
        .locator("#chat")
        .evaluate((el) => (el.textContent = "After pause"));
      await page.goto(base + "options.html#ChatGPT%20History");
      await button("Open library").waitFor();
      await button("Open sidebar").click();
      await page.waitForFunction(async () =>
        (
          await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })
        ).some((c) => c.documentUrl.endsWith("assistant.html?view=history")),
      );
      await page.waitForFunction(async () =>
        (await chrome.runtime.getContexts({})).some((c) =>
          c.documentUrl?.endsWith("chatgpt-history.html?panel"),
        ),
      );
      await page.goto(base + "chatgpt-history.html?panel");
      await page.getByText("Snow train", { exact: true }).waitFor();
      assert.equal(await page.getByText("After pause").count(), 0);
      await input.press("Control+n");
      await page.locator("#hit-1[data-selected=true]").waitFor();
      await input.press("Control+p");
      await page.locator("#hit-0[data-selected=true]").waitFor();
      await page.goto(base + "popup.html");
      await button("Command palette").click();
      await page
        .getByRole("combobox", { name: "Search Browser Mods" })
        .fill("gpt holiday");
      await page.getByText(/ChatGPT History · Planning/).waitFor();
      await page.goto(base + "options.html#ChatGPT%20History");
      await button("Import from Chrome history").click();
      await page.getByText(/matching links found/).waitFor();
      const download = page.waitForEvent("download");
      await button("Export JSON").click();
      const backup = await (await download).path();
      const data = await fs.readFile(backup, "utf8");
      assert(
        !data.includes("private=yes") && !data.includes("Private message text"),
      );
      page.once("dialog", (d) => d.accept());
      await button("Clear history and pause").click();
      await page.getByText(/0 chats · 0 projects/).waitFor();
      await page.locator('input[type="file"]').setInputFiles(backup);
      await page.getByText("Backup merged.").waitFor();
      await page.goto(base + "chatgpt-history.html");
      await button("Unpin").waitFor();
      console.log("ChatGPT History browser checks passed");
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(0, 800));
      throw e;
    }
  } finally {
    await context?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
