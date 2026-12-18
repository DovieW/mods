const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { build } = require("esbuild");
const helper = process.env.MODS_TEST_BROWSER_HOST;
const site = "https://books.example/";
const html = `<!doctype html><title>Example</title><main><h1>Search catalog</h1>
<p>A <a href="/catalog?ticket=private-token#fragment">catalog</a> of books</p>
<form action="/search" method="post" role="search" onsubmit="event.preventDefault();document.querySelector('h1').textContent='Results '+this.q.value">
<input type=hidden name=csrf value="private-token"><input type=search aria-label="Keywords" name=q>
<select aria-label="Sort"><option>Popular</option><option>Recent</option></select><button>Search</button></form>
<form method="post" action="/mail" onsubmit="event.preventDefault();window.sent=(window.sent||0)+1"><input name=note value="approved text"><button>Send</button></form>
<form action="/security"><input type=password value="password-secret"><button>Next</button></form>
<button type=button onclick="this.dataset.count=String(1+Number(this.dataset.count||0));this.dataset.trusted=event.isTrusted">Show more</button>
<div style="height:2000px"></div><button type=button>Show less</button>
</main>`;
const harness = `
import {catalog} from "./src/features/assistant/adapters/catalog";
import {toggleTool,saveControls} from "./src/features/assistant/adapters/controls";
import {workspaceStatus,clearWorkspace,workspaceContext} from "./src/features/assistant/adapters/workspace";
import {activityDetail} from "./src/features/assistant/domain/activity";
globalThis.setup=async()=>{
 const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
 globalThis.abort=new AbortController();
 globalThis.tools=catalog(tab.windowId,"tab",tab,abort.signal,()=>{});
};
globalThis.api={toggleTool,saveControls,workspaceStatus,clearWorkspace,workspaceContext,activityDetail};
globalThis.call=async(name,args,doApply)=>{
 try{
  const entry=tools.get(name);
  const result=await entry.run({tab:"current",...args},{signal:abort.signal});
  if("apply" in result){
    globalThis.preview=result;
    if(!doApply)return {review:!!result.requiresConfirmation,preview:result.preview};
    await result.check();
    return {ok:true,data:await result.apply(),review:!!result.requiresConfirmation};
  }
  return result;
 }catch(e){return {ok:false,error:e.message}}
};
`;
async function start(root, device) {
  const home = path.join(root, device);
  const extension = path.join(root, "extension");
  const profile = path.join(home, "profile");
  const config = path.join(home, "config");
  const browser = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: config },
    args: [
      "--disable-background-networking",
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  });
  const worker =
    browser.serviceWorkers()[0] ??
    (await browser.waitForEvent("serviceworker"));
  const origin = "chrome-extension://" + new URL(worker.url()).host + "/";
  if (helper) {
    for (const parent of [
      profile,
      path.join(config, "google-chrome"),
      path.join(config, "chromium"),
    ]) {
      const dir = path.join(parent, "NativeMessagingHosts");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, "com.doview.browser_mods.json"),
        JSON.stringify({
          name: "com.doview.browser_mods",
          type: "stdio",
          description: "Temporary workspace test",
          path: path.resolve(helper),
          allowed_origins: [origin],
        }),
      );
    }
  }
  await browser.route("https://books.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: html }),
  );
  const page = browser.pages()[0];
  await page.goto(site + "?auth=other-secret");
  const panel = await browser.newPage();
  panel.on("pageerror", (err) =>
    console.error("Fixture error", err.message.slice(0, 220)),
  );
  await panel.goto(origin + "workspace-test.html");
  await page.bringToFront();
  const setup = () => panel.evaluate(() => setup());
  await panel.evaluate(async () => {
    await chrome.storage.local.set({
      "mods.settingsProfiles.v1": {
        profiles: [
          { id: "personal", name: "Personal", shared: true, values: {} },
        ],
        enabled: ["personal"],
        override: "personal",
      },
    });
  });
  await setup();
  const run = (name, args = {}, apply = true) =>
    panel.evaluate(
      ([name, args, apply]) => call(name, args, apply),
      [name, args, apply],
    );
  const ok = async (...args) => {
    const r = await run(...args);
    assert.equal(r.ok, true, r.error);
    return r.data;
  };
  const get = async (category, query) => {
    const { items } = await ok("page_elements", {
      category,
      query,
      offset: null,
    });
    assert.ok(items.length, query);
    return items[0].ref;
  };
  const button = (q) => get("buttons", q);
  const sync = () =>
    panel.evaluate(async () =>
      Object.fromEntries(
        Object.entries(await chrome.storage.sync.get(null)).filter(([key]) =>
          key.startsWith("mods.assistant.steps."),
        ),
      ),
    );
  return { browser, page, panel, run, ok, get, button, sync, setup };
}
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-workspace-"));
  const extension = path.join(root, "extension");
  let a, b;
  try {
    await fs.cp(path.resolve(__dirname, "../.output/chrome-mv3"), extension, {
      recursive: true,
    });
    const manifestPath = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    manifest.host_permissions = [
      ...(manifest.host_permissions ?? []),
      site + "*",
    ];
    manifest.permissions = [
      ...new Set([...manifest.permissions, "nativeMessaging"]),
    ];
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (p) => p !== "nativeMessaging",
    );
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await fs.writeFile(
      path.join(extension, "workspace-test.html"),
      '<script src="workspace-test.js"></script>',
    );
    await build({
      stdin: {
        contents: harness,
        loader: "ts",
        resolveDir: path.resolve(__dirname, ".."),
      },
      bundle: true,
      platform: "browser",
      target: "chrome130",
      jsx: "automatic",
      outfile: path.join(extension, "workspace-test.js"),
    });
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
