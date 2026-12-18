const {
  checkPanel,
  checkSync,
  checkTabs,
  checkScale,
  checkFullStorage,
  until,
} = require("./chatgpt-history-flows.cjs");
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
    manifest.host_permissions = [
      "https://chatgpt.com/*",
      "https://claude.ai/*",
      "https://gemini.google.com/*",
      "https://grok.com/*",
    ];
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
    const fixtures = {
      "chatgpt.com": `<title>Winter holiday</title><button id="native" data-testid="search-chats-button" onclick="this.textContent='Native opened'">Search chats</button>
      <nav><a href="/g/g-p-abc/project">Planning</a><a id="chat" data-created-at="2024-07-22T12:00:00Z" data-updated-at="2025-12-09T12:00:00Z" href="/g/g-p-abc/c/one?private=yes">Winter holiday</a><a href="/c/two">Other item</a></nav>
      <article data-message-author-role="user"><a href="/c/private">Private message text</a></article>`,
      "claude.ai": `<title>Workroom | Claude</title><main><a href="/chat/one"><h2>Launch checklist</h2><p>Private message text</p></a></main>
         <aside><a href="/project/proj">Workroom</a></aside><div class="font-claude-response"><a href="/chat/private">Private message text</a></div>`,
      "gemini.google.com": `<title>Google Gemini</title><nav><button aria-label="Google Account: Test (test@example.org)">Account</button>
       <a href="/u/1/app/one?token=private"><span class="conversation-title">Mortgages</span></a></nav>
       <user-query><a href="/app/hidden">Private message text</a></user-query>`,
      "grok.com": `<title>Space flight - Grok</title><nav><a href="/c/one">Space flight</a><a href="/project/lunar">Moon</a></nav>
       <div class="markdown"><a href="/c/hidden">Private message text</a></div>`,
    };
    for (const host of Object.keys(fixtures))
      await context.route("https://" + host + "/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<!doctype html>" + fixtures[host],
        }),
      );
    async function visit(url) {
      const t = await context.newPage();
      await t.goto(url);
      return t;
    }
    const chat = await visit("https://chatgpt.com/c/one");
    const page = await visit(base + "chatgpt-history.html");
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(String(e));
      console.error(e);
    });
    const button = (name, root = page) =>
      root
        .getByRole("button", { name, exact: typeof name === "string" })
        .first();
    const text = (name, root = page) =>
      root.getByText(name, { exact: true }).first();
    const input = page.getByRole("searchbox", {
      name: "Search AI Chat History",
    });
    const row = (name) =>
      page.locator("article").filter({ hasText: name }).first();
    const act = async (name, action) => {
      const el = row(name);
      await el.hover();
      await button(action, el).click();
    };
    const screenshot = async (name) => {
      if (process.env.MODS_UI_ARTIFACTS)
        await page.screenshot({
          path: path.join(process.env.MODS_UI_ARTIFACTS, name + ".png"),
        });
    };
    try {
      // No automatic page visits, observers or collection before opt-in.
      await text("Collect from your sites").waitFor();
      assert.equal(await page.locator("article").count(), 0);
      assert.equal(
        await page.evaluate(async () =>
          (await chrome.scripting.getRegisteredContentScripts()).some(
            (s) => s.id === "mods-chat-history",
          ),
        ),
        false,
      );
      for (const provider of ["ChatGPT", "Gemini", "Claude", "Grok"])
        await text(provider, page.locator(".history-sites")).click();
      await button("Hide guide").click();
      await text("3 results").waitFor();
      await until(
        () =>
          page.evaluate(
            async () =>
              (await chrome.scripting.getRegisteredContentScripts()).find(
                (s) => s.id === "mods-chat-history",
              )?.matches?.length === 4,
          ),
        "Four provider scripts did not register",
      );
      await chat
        .locator("#chat")
        .evaluate((el) => (el.textContent = "Snow train"));
      await text("Snow train").waitFor();
      fixtures["chatgpt.com"] = fixtures["chatgpt.com"].replaceAll(
        "Winter holiday",
        "Snow train",
      );
      assert.match(
        await row("Snow train").locator("small").last().textContent(),
        /Tue/,
      );
      await input.fill("Winter holiday");
      await row("Snow train").waitFor();
      await input.fill("");
      const claude = await visit("https://claude.ai/project/proj");
      await visit("https://gemini.google.com/u/1/app/one");
      await visit("https://grok.com/c/one");
      await page.bringToFront();
      await text("8 results").waitFor();
      await text("Claude · Workroom").waitFor();
      await claude
        .locator("h2")
        .evaluate((el) => (el.textContent = "Launch plan"));
      await text("Launch plan").waitFor();
      await input.fill("checklist");
      await text("1 result").waitFor();
      await input.fill("");
      await act("Snow train", "Move to folder");
      await page.getByLabel("Folder name").fill("Favorites");
      await button("Save").click();
      await page
        .getByText(/Planning · Favorites/)
        .waitFor({ state: "attached" });
      await act("Snow train", "Edit title and notes");
      await page.getByLabel("Custom title").fill("Alpine booking");
      await page
        .getByLabel("Personal notes")
        .fill("remember to book a sleeper");
      await button("Save").click();
      await row("Alpine booking").waitFor();
      for (const term of [
        "sleeper",
        "winter holiday",
        "Snow train",
        "Favorites",
        "Alpine",
      ]) {
        await input.fill(term);
        await text("1 result").waitFor();
        await row("Alpine booking").waitFor();
      }
      assert.match(
        await button(
          "Edit title and notes",
          row("Alpine booking"),
        ).getAttribute("title"),
        /Snow train[\s\S]*2024/,
      );
      await input.fill("vacation");
      await text("0 results").waitFor();
      await button("Filters").click();
      await page.getByText("Include related words").click();
      await row("Alpine booking").waitFor();
      await page.keyboard.press("Escape");
      await input.fill("");
      await button("Projects").click();
      await act("Planning", "Browse project chats");
      await text("1 result").waitFor();
      await row("Alpine booking").waitFor();
      await button("All").click();
      await button("Project").click();
      await page
        .getByRole("searchbox", { name: "Search projects" })
        .fill("Work");
      await button("Workroom").click();
      await text("1 result").waitFor();
      await row("Launch plan").waitFor();
      await button("All").click();
      await button("Local folder").click();
      await page.getByRole("searchbox", { name: "Search folders" }).fill("fav");
      await button("Favorites").click();
      await text("1 result").waitFor();
      await button("Saved searches").click();
      await page.getByLabel("Name this search").fill("Favorites view");
      await button("Save current search").click();
      await button("All").click();
      await text("8 results").waitFor();
      await button("Saved searches").click();
      await button("Favorites view").click();
      await text("1 result").waitFor();
      await button("All").click();
      await act("Alpine booking", "Pin");
      await act("Launch plan", "Pin");
      await page.locator(".history-pin").nth(1).waitFor();
      // Use real DataTransfer events. Chromium headless can stall during native
      // drag interception on extension pages.
      const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
      await row("Launch plan").dispatchEvent("dragstart", { dataTransfer });
      await page.locator(".history-drop").waitFor();
      await row("Alpine booking").dispatchEvent("dragover", { dataTransfer });
      await row("Alpine booking").dispatchEvent("drop", { dataTransfer });
      await dataTransfer.dispose();
      await page
        .locator(".history-pin")
        .first()
        .filter({ hasText: "Launch plan" })
        .waitFor();
      await act("Space flight", "Archive");
      await text("7 results").waitFor();
      await button("Filters").click();
      await button("Archive", page.locator(".history-pop")).click();
      await text("1 result").waitFor();
      await act("Space flight", "Restore from archive");
      await button("All").click();
      await text("8 results").waitFor();
      await page.reload();
      await page.locator(".history-pin").nth(1).waitFor();
      await input.press("Control+n");
      await page.locator("#hit-1[data-selected=true]").waitFor();
      await input.press("Control+p");
      await page.locator("#hit-0[data-selected=true]").waitFor();
      await input.press("Control+Space");
      await input.press("ArrowDown");
      await input.press("Control+Space");
      await button("Open in tab group").click();
      await page.getByLabel("Group name").fill("Selection");
      await button("Open group").click();
      await until(
        () =>
          page.evaluate(
            async () =>
              (await chrome.tabGroups.query({ title: "Selection" })).length ===
              1,
          ),
        "Missing group",
      );
      await until(
        () =>
          page.evaluate(
            async () =>
              (
                await chrome.tabs.query({
                  groupId: (
                    await chrome.tabGroups.query({ title: "Selection" })
                  )[0].id,
                })
              ).length === 2,
          ),
        "Group did not contain two tabs",
      );
      const groupIds = await page.evaluate(async () =>
        (
          await chrome.tabs.query({
            groupId: (await chrome.tabGroups.query({ title: "Selection" }))[0]
              .id,
          })
        ).map((t) => t.id),
      );
      await page.evaluate((ids) => chrome.tabs.remove(ids), groupIds);
      await page.mouse.move(0, 0);
      for (const width of [300, 365, 860]) {
        await page.setViewportSize({ width, height: 710 });
        const fit = await page.evaluate(() => {
          const nav = document
            .querySelector(".history-pills")
            .getBoundingClientRect();
          return (
            document.documentElement.scrollWidth <= innerWidth &&
            Array.from(document.querySelectorAll("nav button")).every(
              (el) =>
                el.getBoundingClientRect().top >= nav.top &&
                el.getBoundingClientRect().bottom <= nav.bottom + 1,
            )
          );
        });
        assert(fit, "filters fit without clipping at " + width);
        await screenshot("history-" + width);
      }
      if (process.env.HISTORY_SCREEN)
        await page.screenshot({ path: process.env.HISTORY_SCREEN });
      await page.setViewportSize({ width: 1280, height: 720 });
      async function openChatPalette(tab) {
        await tab.bringToFront();
        await tab.keyboard.press("Control+k");
        return until(
          () =>
            tab
              .frames()
              .find((f) => f.url().startsWith(base + "launcher.html")),
          "ChatGPT shortcut didn't open the history palette",
        );
      }
      const palette = await openChatPalette(chat);
      await palette.getByRole("option", { name: /Alpine booking/ }).waitFor();
      assert.equal(await palette.getByText("Launch plan").count(), 0);
      await button("Projects", palette).click();
      await palette
        .getByRole("option", { name: /Alpine booking/ })
        .waitFor({ state: "detached" });
      await palette.getByRole("option", { name: /Planning/ }).waitFor();
      if (process.env.MODS_UI_ARTIFACTS)
        await chat.screenshot({
          path: path.join(process.env.MODS_UI_ARTIFACTS, "history-palette.png"),
        });
      await button("ChatGPT search", palette).click();
      await chat
        .locator("#native")
        .filter({ hasText: "Native opened" })
        .waitFor();
      // On the home page a collapsed sidebar may expose only native Ctrl+K.
      await context.route("https://chatgpt.com/", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><title>ChatGPT</title><textarea></textarea>",
        }),
      );
      const home = await visit("https://chatgpt.com/");
      await home.evaluate(() =>
        window.addEventListener("keydown", (event) => {
          if (event.ctrlKey && event.key === "k")
            document.body.dataset.native = "open";
        }),
      );
      await home.locator("textarea").fill("Keep this draft");
      const homePalette = await openChatPalette(home);
      await homePalette
        .getByRole("option", { name: /Alpine booking/ })
        .waitFor();
      assert.equal(
        await home.locator("body").getAttribute("data-native"),
        null,
      );
      await button("ChatGPT search", homePalette).click();
      await home.locator("body[data-native=open]").waitFor();
      assert.equal(
        await home.locator("textarea").inputValue(),
        "Keep this draft",
      );
      await home.close();
      await page.bringToFront();
      await page.goto(base + "popup.html");
      await button("Command palette").click();
      const search = page.getByRole("combobox", {
        name: "Search Browser Mods",
      });
      await search.fill("gpt holiday");
      await page
        .getByText(/AI Chat History · ChatGPT · Pinned · Planning/)
        .waitFor();
      await search.fill("ai mortgage");
      await page.getByText(/AI Chat History · Gemini/).waitFor();
      await page.goto(base + "options.html#ChatGPT%20History");
      await button("Open library").waitFor();
      await screenshot("history-settings");
      const bindings = await page.evaluate(async () =>
        (await chrome.commands.getAll())
          .map((cmd) => cmd.name)
          .filter((name) => name.startsWith("mods-chat-history-"))
          .sort(),
      );
      assert.deepEqual(
        bindings,
        [1, 2, 3].map((n) => "mods-chat-history-" + n),
      );
      async function bindThird(label, action) {
        await page.getByLabel("History shortcut 3").click();
        await page.getByRole("option", { name: label, exact: true }).click();
        await until(
          () =>
            page.evaluate(async (action) => {
              const key = "mods.chatHistory.options.personal";
              return (
                (await chrome.storage.local.get(key))[key]?.shortcuts[2] ===
                action
              );
            }, action),
          "History binding was not saved",
        );
      }
      await bindThird("Show pinned", "pins");
      const opened = context.waitForEvent("page");
      const shortcut = await page.evaluate(() =>
        chrome.runtime.sendMessage({
          target: "background",
          type: "run-command",
          command: "chat-history-3",
        }),
      );
      assert.equal(shortcut.ok, true);
      const pins = await opened;
      await pins.waitForURL(base + "chatgpt-history.html?show=pins");
      await pins.getByText("Alpine booking", { exact: true }).first().waitFor();
      await pins.close();
      await page.bringToFront();
      await bindThird("Toggle pin on current chat", "save");
      await button("Open sidebar").click();
      await until(
        () =>
          page.evaluate(async () =>
            (
              await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })
            ).some((c) =>
              c.documentUrl.endsWith("assistant.html?view=history"),
            ),
          ),
        "Missing sidebar",
      );
      await until(
        () =>
          page.evaluate(async () =>
            (await chrome.runtime.getContexts({})).some((c) =>
              c.documentUrl?.endsWith("chatgpt-history.html?panel"),
            ),
          ),
        "Missing history frame",
      );
      await checkPanel(context, page, base.slice(0, -1));
      await page.getByText("Use Ctrl+K for AI Chat History on ChatGPT").click();
      await until(
        () =>
          page.evaluate(async () =>
            (await chrome.storage.local.get("mods.chatHistory.collector"))[
              "mods.chatHistory.collector"
            ].endsWith("|off"),
          ),
        "Key override did not turn off",
      );
      await chat.evaluate(() =>
        window.addEventListener("keydown", (e) => {
          if (e.ctrlKey && e.key === "k")
            document.body.dataset.nativeKey = "yes";
        }),
      );
      await chat.bringToFront();
      await chat.keyboard.press("Control+k");
      await chat.locator("body[data-native-key=yes]").waitFor();
      await page.bringToFront();
      await page.getByText("Collect ChatGPT links").click();
      await until(
        () =>
          page.evaluate(
            async () =>
              !(await chrome.scripting.getRegisteredContentScripts())
                .find((s) => s.id === "mods-chat-history")
                .matches.includes("https://chatgpt.com/*"),
          ),
        "ChatGPT collector remained enabled",
      );
      await chat
        .locator("#chat")
        .evaluate((el) => (el.textContent = "After pause"));
      await page.goto(base + "chatgpt-history.html?panel");
      await text("Alpine booking").waitFor();
      assert.equal(await page.getByText("After pause").count(), 0);
      await page.goto(base + "options.html#AI%20Chat%20History");
      await button("Import from Chrome history").click();
      await page.getByText(/matching links found/).waitFor();
      const download = page.waitForEvent("download");
      await button("Export JSON").click();
      const backup = await (await download).path(),
        data = await fs.readFile(backup, "utf8");
      assert(
        !data.includes("private=yes") &&
          !data.includes("Private message text") &&
          !data.includes("token=private"),
      );
      assert.equal(
        JSON.parse(data).items.find((e) => e.custom === "Alpine booking").title,
        "Snow train",
      );
      page.once("dialog", (d) => d.accept());
      await button("Clear history and pause").click();
      await page.getByText(/0 chats · 0 projects/).waitFor();
      await page.locator('input[type="file"]').setInputFiles(backup);
      await page.getByText("Backup merged.").waitFor();
      await page.goto(base + "chatgpt-history.html");
      await page.locator(".history-pin").nth(1).waitFor();
      await page.goto(base + "options.html#Browser%20Sync");
      await page.getByText("Items by size").waitFor();
      await screenshot("browser-sync");
      await checkTabs({ page, base, worker, chat });
      await checkSync({ page, root, base, extension });
      await checkFullStorage(page, base);
      await checkScale(page, base);
      assert.deepEqual(errors, []);
      console.log("AI Chat History browser checks passed");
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
