const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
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
async function prepare(root) {
  const extension = path.join(root, "extension");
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
}
module.exports = { start, prepare, helper };
