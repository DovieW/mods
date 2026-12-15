const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sort-tabs-"));
  const ext = path.join(root, "ext");
  let context;
  try {
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION ||
        path.resolve(__dirname, "../.output/chrome-mv3"),
      ext,
      { recursive: true },
    );
    const file = path.join(ext, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(file));
    manifest.host_permissions = ["https://*/*"];
    await fs.writeFile(file, JSON.stringify(manifest));
    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        headless: true,
        channel: "chromium",
        args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext],
      },
    );
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const origin = new URL(worker.url()).host;
    await context.route("https://fixture.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<title>Project</title>",
      }),
    );
    await context.route("https://pinned.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<title>Personal</title>",
      }),
    );
    const pinned = await context.newPage();
    await pinned.goto("https://pinned.test/privateQuery");
    await worker.evaluate(async () => {
      const [t] = await chrome.tabs.query({ url: "https://pinned.test/*" });
      await chrome.tabs.update(t.id, { pinned: true });
    });
    const requests = [];
    await context.route("https://api.openai.com/**", (route) => {
      const body = route.request().postDataJSON();
      requests.push(body);
      assert(!body.input.includes("privateQuery"));
      assert(!JSON.stringify(body).includes("pinned.test"));
      const result = body.questions
        ? {
            answers: body.questions.map((q) => ({
              name: q.name,
              type: "choice",
              choice:
                q.choices[0].value === "yes"
                  ? q.name === "tab_1"
                    ? "yes"
                    : "no"
                  : "0",
            })),
            usage: { total_tokens: 11 },
          }
        : {
            object: "response",
            output: [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify(
                      body.text.format.name === "review_edits"
                        ? {
                            changes: [
                              {
                                index: -2,
                                name: "Research",
                                description: "Reading",
                                ids: [1],
                              },
                            ],
                          }
                        : {
                            topics: [
                              {
                                name: "Project",
                                description: "project docs",
                                ids: [],
                              },
                            ],
                          },
                    ),
                  },
                ],
              },
            ],
          };
      return route.fulfill({ json: result });
    });
    for (const n of [1, 2, 3])
      await (
        await context.newPage()
      ).goto("https://fixture.test/" + n + "?privateQuery");
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on("pageerror", (e) => console.error(e.message));
    await page.goto(
      "chrome-extension://" + origin + "/options.html#AI%20provider",
    );
    await page.getByLabel("API key", { exact: true }).fill("fixture");
    await page
      .getByRole("button", { name: "Save API key", exact: true })
      .click();
    await page.getByText("API key saved.", { exact: true }).waitFor();
    await page.goto(
      "chrome-extension://" + origin + "/options.html#Sort%20Tabs",
    );
    const panel = page.locator("#sort-tabs");
    const click = (name) =>
      panel.getByRole("button", { name, exact: true }).click();
    const state = () =>
      worker.evaluate(async () =>
        (await chrome.tabs.query({}))
          .filter((t) => t.url.includes("fixture.test"))
          .map((t) => [t.id, t.windowId, t.groupId]),
      );
    const original = await state();
    try {
      const select = async (label, value) => {
        await panel.getByRole("combobox", { name: label }).click();
        await page.getByRole("option", { name: value, exact: true }).click();
      };
      await click("Categories");
      await click("Add category");
      await panel.getByLabel("Category 1 name").fill("Study");
      await panel
        .getByLabel("Category 1 description")
        .fill("Reading and tutorials");
      await panel.getByLabel("Category set name").fill("My routine");
      await click("Save as new set");
      await panel.getByLabel("Category 1 name").fill("Study materials");
      await click("Update selected set");
      if (process.env.SORT_EDITOR_SCREENSHOT)
        await page.screenshot({ path: process.env.SORT_EDITOR_SCREENSHOT });
      assert.equal(requests.length, 0);
      await page.reload();
      await click("Categories");
      await panel.getByText("Generate new categories", { exact: true }).click();
      await page.getByRole("option", { name: /My routine/ }).click();
      assert.equal(
        await panel.getByLabel("Category 1 name").inputValue(),
        "Study materials",
      );
      await click("Delete selected set");
      await click("Context");
      await panel.getByText(/Find and exclude tabs/).click();
      await panel.getByLabel("Find tabs").fill("test/3");
      await click("Exclude matches");
      await panel.getByText(/for 2 tabs to OpenAI/).waitFor();
      await select("Match tabs by", "Regex");
      await panel.getByLabel("Find tabs").fill("test/3[?]");
      await click("Run regex");
      await panel.getByText("1 matches", { exact: true }).waitFor();
      await click("Restore matches");
      await select("Match tabs by", "Natural language");
      await panel.getByLabel("Find tabs").fill("exclude tutorials");
      await click("Find with OpenAI");
      await panel.getByText("1 matches", { exact: true }).waitFor();
      await click("Exclude matches");
      await panel
        .getByLabel("Instructions for this run")
        .fill("Prefer research projects");
      await panel.getByText(/Send my window labels/).click();
      await panel.getByPlaceholder(/Optional AI label/).fill("Workbench");
      await panel.getByText("Pinned · pinned.test", { exact: true }).waitFor();
      await panel.getByText(/Exclude Window .*Workbench/).waitFor();
      if (process.env.SORT_LABEL_SCREENSHOT)
        await panel
          .locator(".sort-window")
          .first()
          .screenshot({ path: process.env.SORT_LABEL_SCREENSHOT });
      await panel.getByText("Use window membership", { exact: true }).click();
      await click("Scope");
      await panel.getByText(/Use Priority for Luna/).click();
      await click("Preview sort");
      await panel.getByText("Review changes").waitFor();
      const discovery = requests.find((b) => b.instructions);
      assert.match(discovery.instructions, /Prefer research projects/);
      assert.equal(discovery.service_tier, "priority");
      const items = JSON.parse(discovery.input).items;
      assert.equal(items.length, 2);
      assert(
        items.every(
          (t) =>
            t.win === 0 &&
            t.windowName === "Workbench" &&
            !t.url.endsWith("/1"),
        ),
      );
      await click("Context");
      await click("Restore matches");
      await panel.getByText(/Restored tabs require/).waitFor();
      await panel.getByText(/Find and exclude tabs/).click();
      await click("Preview sort");
      await panel.getByText("Review changes").waitFor();
      assert.deepEqual(await state(), original);
      await panel.getByLabel("Request changes").fill("Split research");
      await click("Revise preview");
      await panel.getByText(/Research · 1 tabs?/).waitFor();
      await click("Undo revision");
      await panel.getByText(/Project · 3 tabs/).click();
      await panel
        .getByRole("button", { name: "Exclude tab", exact: true })
        .first()
        .click();
      await panel.getByText(/2 tabs to sort/).waitFor();
      await click("Context");
      await panel.getByText(/Find and exclude tabs/).click();
      await click("Restore matches");
      await select("Assign matches", "Unmatched");
      await click("Review");
      await panel.getByText(/2 tabs to sort/).waitFor();
      await click("Context");
      await select("Assign matches", "Project");
      await panel.getByText(/Find and exclude tabs/).click();
      await click("Scope");
      await panel.getByText("Off", { exact: true }).click();
      await page.getByRole("option", { name: "Abbreviated" }).click();
      await click("Review");
      await panel.getByText("Review changes").scrollIntoViewIfNeeded();
      if (process.env.SORT_SCREENSHOT)
        await page.screenshot({ path: process.env.SORT_SCREENSHOT });
      await click("Apply sort");
      await panel.getByText(/Sorted\. Undo/).waitFor();
      const sorted = await state();
      assert.equal(sorted.length, 3);
      const titles = () =>
        worker.evaluate(async () =>
          (await chrome.tabs.query({}))
            .filter((t) => t.url.includes("fixture.test"))
            .map((t) => t.title),
        );
      assert((await titles()).every((s) => s === "[Proje] Project"));
      assert(sorted.every((t) => t[2] >= 0 && t[2] === sorted[0][2]));
      await click("Undo last sort");
      await panel.getByText(/Original arrangement restored/).waitFor();
      assert.deepEqual(await state(), original);
      assert((await titles()).every((s) => s === "Project"));

      await click("Preview sort");
      await panel.getByText("Review changes").waitFor();
      await worker.evaluate(async (id) => {
        const w = await chrome.windows.create({
          url: "about:blank",
          focused: false,
        });
        await chrome.tabs.move(id, { windowId: w.id, index: -1 });
      }, original[2][0]);
      await click("Apply sort");
      await panel.getByText(/Tabs or groups changed/).waitFor();
      const split = await state();
      await click("Scope");
      await panel.getByText("Current window", { exact: true }).click();
      await page
        .getByRole("option", { name: "All windows", exact: true })
        .click();
      await panel.getByText(/Move tabs between/).click();
      await click("Preview sort");
      await panel.getByText("Review changes").waitFor();
      await panel.getByText(/Project · 3 tabs/).click();
      await panel
        .getByText(/From Window/)
        .first()
        .waitFor();
      await click("Apply sort");
      await panel.getByText(/Sorted\. Undo/).waitFor();
      assert.equal(new Set((await state()).map((t) => t[1])).size, 1);
      await click("Undo last sort");
      await panel.getByText(/Original arrangement restored/).waitFor();
      assert.deepEqual(await state(), split);
      await worker.evaluate(
        async (ids) => {
          const groupId = await chrome.tabs.group({ tabIds: ids });
          await chrome.tabGroups.update(groupId, {
            title: "Original",
            color: "blue",
            collapsed: true,
          });
        },
        original.slice(0, 2).map((row) => row[0]),
      );
      await page.reload();
      await panel
        .getByText("Preserve existing groups", { exact: true })
        .click();
      await page.getByRole("option", { name: "Exclude from analysis" }).click();
      await panel.getByText(/for 1 tab to OpenAI/).waitFor();
      await click("Context");
      await panel.getByText(/Include Original/).click();
      await panel.getByText(/for 3 tabs to OpenAI/).waitFor();
      await click("Preview sort");
      await panel.getByText("Review changes").waitFor();
      await click("Context");
      await panel.getByText(/Include Original/).click();
      await panel.getByText(/Group exceptions changed/).waitFor();
      await click("Scope");
      await panel.getByText("Exclude from analysis", { exact: true }).click();
      await page.getByRole("option", { name: "Allow regrouping" }).click();
      await panel.getByText(/Create Chrome groups/).click();
      await click("Preview sort");
      await panel.getByText("Review changes").waitFor();
      await panel.getByLabel("Category set name").fill("Saved project");
      await click("Save as new set");
      await click("Apply sort");
      await panel.getByText(/Sorted\. Undo/).waitFor();
      assert((await state()).every((t) => t[2] === -1));
      await click("Undo last sort");
      await panel.getByText(/Original arrangement restored/).waitFor();
      const restored = await worker.evaluate(() =>
        chrome.tabGroups.query({ title: "Original" }),
      );
      assert.equal(restored[0].color, "blue");
      assert.equal(restored[0].collapsed, true);
      await page.reload();
      await click("Categories");
      await panel.getByText("Generate new categories", { exact: true }).click();
      await page.getByRole("option", { name: /Saved project/ }).click();
      await panel
        .getByRole("button", { name: "Delete selected set" })
        .waitFor();
    } catch (e) {
      console.error((await page.locator("body").innerText()).slice(-800));
      throw e;
    }
  } finally {
    await context?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})();
