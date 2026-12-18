const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { start, prepare, helper } = require("./assistant-workspace-fixture.cjs");
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-workspace-"));
  let a, b;
  try {
    await prepare(root);
    a = await start(root, "desktop");
    const { ok, run, page, panel, button, get } = a;
    const { markdown } = await ok("page_markdown", { offset: null });
    assert.match(markdown, /catalog/);
    assert.doesNotMatch(
      markdown,
      /private-token|password-secret|approved text|other-secret/,
    );
    const q = await get("fields", "Keywords");
    const draft = { ref: q, value: "local-only-secret" };
    assert.equal((await run("page_fill_draft", draft, false)).review, false);
    await ok("page_fill_draft", draft);
    const search = { ref: await button("Search") };
    const info = await run("page_submit_search", search, false);
    assert.equal(info.review, false, JSON.stringify(info));
    assert.doesNotMatch(info.preview, /private-token/);
    await ok("page_submit_search", search);
    assert.equal(
      await page.locator("h1").textContent(),
      "Results local-only-secret",
    );
    assert.ok(
      (
        await ok("page_wait", {
          category: "headings",
          label: "Results",
          timeoutMs: null,
        })
      ).element.ref,
    );
    const choices = await ok("workflow_list");
    const workflow = choices.workflows.find((w) => w.steps.length === 2);
    assert.ok(workflow?.ready, JSON.stringify(choices));
    const published = await a.sync();
    assert.doesNotMatch(
      JSON.stringify(published),
      /books\.example|private-token|local-only-secret|Keywords|auth=|approved text|password-secret|other-secret/,
    );
    assert.equal(Object.keys(published).length, 2);
    console.log(
      "PASS clean Markdown, parameterized search, hidden CSRF field, fresh references and opaque sync",
    );
    b = await start(root, "laptop");
    await b.panel.evaluate(
      (entries) => chrome.storage.sync.set(entries),
      published,
    );
    assert.equal((await b.ok("workflow_list")).workflows.length, 2);
    await b.page
      .locator("input[type=search]")
      .evaluate((node) => node.replaceWith(node.cloneNode()));
    const replay = { id: workflow.id, values: ["new search"] };
    const replayed = await b.ok("workflow_run", replay);
    assert.deepEqual(replayed.steps, ["fill", "submit"]);
    assert.equal(
      await b.page.locator("h1").textContent(),
      "Results new search",
    );
    await b.page
      .locator("input[type=search]")
      .evaluate((node) => node.after(node.cloneNode()));
    assert.match((await b.run("workflow_run", replay)).error, /unique/);
    await b.page
      .locator("input[type=search]")
      .last()
      .evaluate((node) => node.remove());
    await b.panel.evaluate(() => api.toggleTool("page_fill_draft", false));
    assert.match((await b.run("workflow_run", replay)).error, /disabled/);
    await b.panel.evaluate(() => api.toggleTool("page_fill_draft", true));
    console.log(
      "PASS second Chrome installation, unique matches, duplicate rejection and revoked tool",
    );
    const send = { ref: await button("Send") };
    const approval = await run("page_click_button", send, false);
    assert.equal(approval.review, true);
    assert.match(approval.preview, /approved text/);
    await page.locator("input[name=note]").fill("different");
    assert.match(
      await panel.evaluate(() =>
        preview.apply().then(
          () => "",
          (err) => err.message,
        ),
      ),
      /changed/,
    );
    assert.equal(await page.evaluate(() => window.sent || 0), 0);
    const sent = await run("page_click_button", send);
    assert.equal(sent.review, true);
    assert.equal(await page.evaluate(() => window.sent), 1);
    assert.match((await run("page_click_button", send)).error, /already/);
    assert.match(
      (await run("page_click_button", { ref: await button("Next") })).error,
      /sign-in/,
    );
    assert.equal(Object.keys(await a.sync()).length, 2);
    console.log(
      "PASS exact approval, changed form rejection, no duplicate sends and manual sign-in",
    );
    await page.evaluate(() => {
      document.body.insertAdjacentHTML(
        "beforeend",
        '<form role="search" action="/results"><input name=keywords type=search aria-label="Find books"></form><form action="/filters"><input type=checkbox aria-label="In stock"><input type=radio name=filter aria-label="Year"></form>',
      );
    });
    const stock = await get("fields", "In stock");
    for (const checked of [true, true, false]) {
      const result = await run("page_set_filter", { ref: stock, checked });
      assert.equal(result.review, false, JSON.stringify(result));
      assert.equal(await page.getByLabel("In stock").isChecked(), checked);
    }
    assert.equal(
      (
        await ok("page_set_filter", {
          ref: await get("fields", "Year"),
          checked: true,
        })
      ).checked,
      true,
    );
    const field = await get("fields", "Find books");
    await ok("page_fill_draft", { ref: field, value: "books" });
    await Promise.all([
      page.waitForURL("**/results?keywords=books"),
      ok("page_submit_search", { ref: field }),
    ]);
    await ok("page_wait", {
      category: "headings",
      label: "Search catalog",
      timeoutMs: 2500,
    });
    assert.match(
      (await run("page_fill_draft", { ref: field, value: "old" })).error,
      /changed|unavailable/,
    );
    console.log(
      "PASS idempotent checkbox, radio, implicit submission, same-tab navigation and stale reference",
    );
    const more = await button("Show more");
    if (helper) {
      for (const action of [
        "wait_visible",
        "hover",
        "click",
        "scroll_into_view",
      ]) {
        const ref =
          action === "scroll_into_view" ? await button("Show less") : more;
        const data = await ok("page_playwright", { action, ref });
        assert.ok(data.completed);
        assert.equal(
          await page.locator("[data-browser-mods-playwright]").count(),
          0,
        );
      }
      assert.equal(
        await page
          .getByText("Show more", { exact: true })
          .getAttribute("data-count"),
        "1",
      );
      assert.equal(
        await page
          .getByText("Show more", { exact: true })
          .getAttribute("data-trusted"),
        "true",
      );
      assert.ok(await page.evaluate(() => scrollY > 0));
      console.log(
        "PASS Desktop Mods native Playwright wait, hover, single trusted click, scroll and cleanup",
      );
      await page.evaluate(() => {
        window.marked = new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            if (!document.querySelector("[data-browser-mods-playwright]"))
              return;
            observer.disconnect();
            const cover = document.createElement("div");
            cover.id = "blocking";
            cover.style.cssText =
              "position:fixed;inset:0;z-index:999999;background:white";
            document.body.append(cover);
            resolve(true);
          });
          observer.observe(document.body, { subtree: true, attributes: true });
        });
      });
      const pending = run("page_playwright", { ref: more, action: "click" });
      await Promise.race([
        page.evaluate(() => window.marked),
        pending.then(() => {
          throw Error("The protected marker was never applied");
        }),
      ]);
      await panel.bringToFront();
      assert.equal((await pending).ok, false);
      await page.bringToFront();
      await page.locator("#blocking").evaluate((el) => el.remove());
      assert.equal(
        await page.locator("[data-browser-mods-playwright]").count(),
        0,
      );
      assert.equal(
        await page
          .getByText("Show more", { exact: true })
          .getAttribute("data-count"),
        "1",
      );
      assert.equal(
        await panel.evaluate(async () => {
          // Chromium's own automation connection also marks the page as attached.
          // Only the extension's attachment authorizes a command through this API.
          const [tab] = await chrome.tabs.query({
            active: true,
            currentWindow: true,
          });
          return chrome.debugger
            .sendCommand({ tabId: tab.id }, "Page.getFrameTree")
            .then(
              () => true,
              () => false,
            );
        }),
        false,
      );
      console.log(
        "PASS interruption detaches debugger and removes marker without dispatching a second click",
      );
    } else {
      assert.match(
        (await run("page_playwright", { action: "hover", ref: more })).error,
        /Desktop Mods/,
      );
      console.log("PASS graceful missing Desktop Mods handoff");
    }
    await b.page
      .locator("input[type=search]")
      .evaluate((field) => (field.name = "changed"));
    await b.ok("workflow_run", { ...replay, values: ["repaired"] });
    assert.equal(await b.page.locator("h1").textContent(), "Results repaired");
    const repaired = await b.sync();
    assert.notDeepEqual(repaired, published);
    assert.doesNotMatch(
      JSON.stringify(repaired),
      /repaired|changed|new search/,
    );
    await b.panel.evaluate(async () => {
      const key = "mods.settingsProfiles.v1";
      window.prior = (await chrome.storage.local.get(key))[key];
      const id = crypto.randomUUID();
      await chrome.storage.local.set({
        [key]: {
          profiles: [{ id, name: "Private", shared: false, values: {} }],
          enabled: [id],
          override: id,
        },
      });
    });
    assert.match(
      (await b.run("workflow_run", replay)).error,
      /profile changed/,
    );
    await b.setup();
    assert.deepEqual((await b.ok("workflow_list")).workflows, []);
    await b.ok("page_fill_draft", {
      ref: await b.get("fields", "Keywords"),
      value: "private",
    });
    assert.equal((await b.ok("workflow_list")).workflows.length, 1);
    assert.deepEqual(await b.sync(), repaired);
    await b.panel.evaluate(() =>
      chrome.storage.local.set({ "mods.settingsProfiles.v1": window.prior }),
    );
    await b.setup();
    await b.panel.evaluate(() => {
      const original = chrome.storage.sync.getBytesInUse.bind(
        chrome.storage.sync,
      );
      window.restore = () => {
        chrome.storage.sync.getBytesInUse = original;
      };
      chrome.storage.sync.getBytesInUse = async () => 99000;
    });
    await b.ok("page_select_option", {
      ref: await b.get("fields", "Sort"),
      value: "Recent",
    });
    assert.equal(
      (await b.panel.evaluate(() => api.workspaceStatus())).pending,
      1,
    );
    assert.deepEqual(await b.sync(), repaired);
    await b.panel.evaluate(() => restore());
    assert.equal(
      (await b.panel.evaluate(() => api.workspaceStatus())).pending,
      0,
    );
    console.log(
      "PASS automatic repair, profile isolation, local retention and quota recovery",
    );
    await b.panel.evaluate(async () =>
      api.clearWorkspace(await api.workspaceContext()),
    );
    assert.deepEqual((await b.ok("workflow_list")).workflows, []);
    await panel.evaluate(() => api.saveControls({ memory: false }));
    assert.match((await run("workflow_list")).error, /disabled|workspace/);
    console.log("PASS clear and disable");
  } finally {
    await a?.browser.close();
    await b?.browser.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
