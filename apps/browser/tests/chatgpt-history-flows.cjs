const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
async function until(fn, msg) {
  for (let i = 0; i < 150; i++) {
    const result = await fn();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw Error(msg);
}
async function checkPanel(browser, source, origin) {
  const cdp = await browser.newCDPSession(source);
  const target = await until(async () => {
    const { targetInfos } = await cdp.send("Target.getTargets");
    return targetInfos.find(
      (info) => info.url === origin + "/assistant.html?view=history",
    );
  }, "Assistant panel target missing");
  const { sessionId } = await cdp.send("Target.attachToTarget", {
    targetId: target.targetId,
    flatten: false,
  });
  let lastId = 0;
  const responses = new Map();
  cdp.on(
    "Target.receivedMessageFromTarget",
    ({ sessionId: other, message }) => {
      if (other !== sessionId) return;
      const result = JSON.parse(message);
      const resolve = responses.get(result.id);
      if (resolve) resolve(result);
    },
  );
  async function send(method, params = {}) {
    const id = ++lastId;
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Panel protocol timed out")),
        5000,
      );
      responses.set(id, (response) => {
        clearTimeout(timer);
        responses.delete(id);
        if (response.error) reject(Error(response.error.message));
        else resolve(response.result);
      });
    });
    await cdp.send("Target.sendMessageToTarget", {
      sessionId,
      message: JSON.stringify({ id, method, params }),
    });
    return result;
  }
  async function evaluate(expression) {
    const value = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (value.exceptionDetails)
      throw Error(
        value.exceptionDetails.exception?.description ??
          value.exceptionDetails.text,
      );
    return value.result.value;
  }

  await send("Emulation.setDeviceMetricsOverride", {
    width: 350,
    height: 730,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const query = `document.querySelector('iframe[title="AI Chat History"]')?.contentDocument`;
  const wait = async (expression) =>
    until(() => evaluate(expression), expression);
  await wait(query + `?.querySelectorAll("article").length>=6`);
  await wait('document.querySelectorAll(".mods-side-view").length===2');
  await evaluate(
    `window.before=${query}; window.before.querySelector("input").focus();1`,
  );
  await send("Input.insertText", { text: "mortgages" });
  await wait(`window.before.body.innerText.includes("1 result")`);
  const switchView = async (name) =>
    evaluate(
      `Array.from(document.querySelectorAll(".mods-side-nav button")).find(b=>b.innerText==="${name}").click()`,
    );
  for (const view of ["WebMCP", "Meetings", "Assistant", "Chats"])
    await switchView(view);
  assert(
    await evaluate(
      `window.before===${query} && window.before.querySelector("input").value==="mortgages"`,
    ),
  );
  await evaluate('window.before.querySelector("input").focus();1');
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await wait('window.before.querySelector("input").value===""');
  if (process.env.MODS_UI_ARTIFACTS) {
    const png = await send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    await fs.writeFile(
      path.join(process.env.MODS_UI_ARTIFACTS, "history-panel.png"),
      Buffer.from(png.data, "base64"),
    );
  }
  await cdp.detach();
  console.log("Panel keeps its library and query across views");
}

const profileKey = "mods.settingsProfiles.v1";
const configKey = "mods.chatHistory.options.personal";
const syncPrefix = "mods.chatHistory.v1.";
const linkUrl = "https://chatgpt.com/c/one";
const own = async (page) =>
  page.evaluate(async () => (await chrome.tabs.getCurrent()).id);
async function checkTabs({ page, base, worker, chat }) {
  await page.goto(base + "chatgpt-history.html");
  const history = await own(page);
  const all = async () =>
    worker.evaluate(async () =>
      (await chrome.tabs.query({}))
        .filter((t) => !t.incognito)
        .map(({ id, url, windowId, index, active }) => ({
          id,
          url,
          windowId,
          index,
          active,
        })),
    );
  const active = async (id) =>
    until(
      async () => (await all()).some((t) => t.id === id && t.active),
      "Tab was not activated",
    );
  const item = page.locator("article").filter({ hasText: "Alpine booking" });
  const link = item.locator(".history-link");
  await item.locator('[data-place="here"]').waitFor();
  const before = await all();
  const source = before.find((t) => t.id === history);
  const original = before.find((t) => t.url === linkUrl);
  await link.click();
  await active(original.id);
  assert.equal((await all()).length, before.length);
  await page.bringToFront();
  const create = async (modifiers, expected) => {
    const old = (await all()).map((t) => t.id);
    await link.click({ modifiers });
    const added = await until(
      async () =>
        (await all()).find(
          (t) =>
            !old.includes(t.id) &&
            t.url.startsWith("https://chatgpt.com/") &&
            t.url.endsWith("/c/one"),
        ),
      "Chat copy missing",
    );
    if (expected === "window") assert.notEqual(added.windowId, source.windowId);
    else {
      assert.equal(added.windowId, source.windowId);
      const list = (await all()).filter((t) => t.windowId === source.windowId);
      assert.equal(
        added.index,
        expected === "adjacent"
          ? list.find((t) => t.id === source.id).index + 1
          : list.length - 1,
      );
    }
    await page.bringToFront();
    return added.id;
  };
  // Additional tab at the end distinguishes adjacent from end-of-window.
  await worker.evaluate(async () => {
    await chrome.tabs.create({ url: "about:blank", active: false });
  });
  await create(["Control"], "adjacent");
  await create(["Control", "Shift"], "end");
  const last = await create(["Shift"], "window");
  await chat.bringToFront();
  await page.bringToFront();
  const pinned = page.getByRole("button", {
    name: "Actions for Alpine booking",
  });
  await item.hover();
  await pinned.click();
  await page
    .getByRole("button", { name: /Close newest duplicate · 4 tabs/ })
    .click();
  await until(
    async () => !(await all()).some((t) => t.id === last),
    "Newest duplicate remained",
  );
  await active(history);
  assert((await all()).some((t) => t.id === original.id));
  await page.getByRole("button", { name: /Close all 3 tabs/ }).click();
  await until(
    async () =>
      !(await all()).some(
        (t) =>
          t.url.startsWith("https://chatgpt.com/") && t.url.endsWith("/c/one"),
      ),
    "Some duplicates remained",
  );
  await active(history);
  await page.keyboard.press("Escape");
  await item.locator('[data-place="none"]').waitFor({ state: "attached" });
  // Open a background copy in another window, then close it without leaving the active window.
  const elsewhere = await worker.evaluate(
    async (url) => (await chrome.windows.create({ url, focused: false })).id,
    linkUrl,
  );
  await page.bringToFront();
  await item.locator('[data-place="elsewhere"]').waitFor();
  await link.click();
  await until(
    async () =>
      await worker.evaluate(
        async (id) => (await chrome.windows.get(id)).focused,
        elsewhere,
      ),
    "Other window was not focused",
  );
  await page.bringToFront();
  await item.hover();
  await pinned.click();
  await page
    .getByRole("dialog", { name: "Pinned actions" })
    .getByRole("button", { name: "Close tab", exact: true })
    .click();
  await active(history);
  await item.locator('[data-place="none"]').waitFor({ state: "attached" });
  await page.keyboard.press("Escape");
  await link.click();
  await page.waitForURL("https://chatgpt.com/g/g-p-abc/c/one");
  assert(
    (await all()).some(
      (t) =>
        t.id === history &&
        t.url.startsWith("https://chatgpt.com/") &&
        t.url.endsWith("/c/one"),
    ),
  );
  await page.goto(base + "chatgpt-history.html");
  console.log(
    "Tab reuse, all opening modifiers, duplicate ordering and focus passed",
  );
}
async function checkSync({ page, root, base, extension }) {
  await page.goto(base + "options.html#Profiles");
  const row = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "Edit Personal" }) });
  await row.getByRole("button", { name: "Sync profile" }).click();
  await row.getByRole("button", { name: "Share profile" }).click();
  const pref = await until(
    () =>
      page.evaluate(async (key) => {
        const state = (await chrome.storage.local.get(key))[key];
        return state?.profiles[0].shared && state;
      }, profileKey),
    "Personal profile not shared",
  );
  await page.goto(base + "options.html#AI%20Chat%20History");
  await page.getByText("Sync my organized links and saved searches").click();
  await until(
    () =>
      page.evaluate(
        async (prefix) =>
          Object.keys(await chrome.storage.sync.get(null)).filter((k) =>
            k.startsWith(prefix),
          ).length >= 3,
        syncPrefix,
      ),
    "Missing shared links and search",
  );
  const remote = await page.evaluate(
    async (prefix) =>
      Object.fromEntries(
        Object.entries(await chrome.storage.sync.get(null)).filter(([k]) =>
          k.startsWith(prefix),
        ),
      ),
    syncPrefix,
  );
  const encoded = JSON.stringify(remote);
  assert.match(encoded, /Alpine booking/);
  assert.match(encoded, /sleeper/);
  assert.match(encoded, /Favorites view/);
  assert.doesNotMatch(
    encoded,
    /Mortgages|example\.org|private=yes|Winter holiday|visits|aliases|accountKey|opened":\d/,
  );
  const second = await chromium.launchPersistentContext(
    path.join(root, "second"),
    {
      headless: true,
      channel: "chromium",
      args: [
        "--disable-extensions-except=" + extension,
        "--load-extension=" + extension,
      ],
    },
  );
  try {
    second.setDefaultTimeout(7000);
    const p = await second.newPage();
    // Restore immediately, even if the new service worker hasn't registered
    // its storage listeners yet. Installation must reconcile existing data.
    await p.goto(base + "chatgpt-history.html", { waitUntil: "commit" });
    await p.evaluate(
      async ({ pref, remote, profileKey, configKey }) => {
        await chrome.storage.local.set({ [profileKey]: pref });
        await chrome.storage.sync.set(remote);
        await chrome.storage.local.set({
          [configKey]: { sites: [], sync: true },
        });
      },
      { pref, remote, profileKey, configKey },
    );
    await p.getByText("Alpine booking", { exact: true }).waitFor();
    assert.equal(
      await p.locator(".history-pin").first().innerText(),
      "Launch plan",
    );
    assert.equal(await p.locator(".history-pin").count(), 2);
    assert(!(await p.getByText("Space flight").count()));
    await p.getByRole("button", { name: "Saved searches" }).click();
    await p
      .getByRole("button", { name: "Favorites view", exact: true })
      .click();
    await p.getByText("1 result").waitFor();
    await p.locator(".history-pin").hover();
    await p.getByRole("button", { name: "Actions for Alpine booking" }).click();
    await p.getByRole("button", { name: "Unpin", exact: true }).click();
    await until(
      () =>
        p.evaluate(
          async (prefix) =>
            Object.entries(await chrome.storage.sync.get(null)).some(
              ([key, value]) =>
                key.startsWith(prefix) &&
                value.entry?.custom === "Alpine booking" &&
                !value.entry.pin,
            ),
          syncPrefix,
        ),
      "Updated pin did not sync",
    );
    const changed = await p.evaluate(
      async (prefix) =>
        Object.fromEntries(
          Object.entries(await chrome.storage.sync.get(null)).filter(([key]) =>
            key.startsWith(prefix),
          ),
        ),
      syncPrefix,
    );
    await page.evaluate((rows) => chrome.storage.sync.set(rows), changed);
    await page.goto(base + "chatgpt-history.html");
    await page
      .locator(".history-row")
      .filter({ hasText: "Alpine booking" })
      .waitFor();
    // An unrelated profile doesn't inherit this library.
    await p.evaluate(async (key) => {
      const previous = (await chrome.storage.local.get(key))[key];
      const next = {
        id: crypto.randomUUID(),
        name: "Other",
        shared: false,
        values: {},
      };
      await chrome.storage.local.set({
        [key]: {
          ...previous,
          profiles: [...previous.profiles, next],
          enabled: [next.id],
          override: next.id,
        },
      });
    }, profileKey);
    await p.getByText("0 results").waitFor();
    assert.equal(await p.locator("article").count(), 0);
  } finally {
    await second.close();
  }
  await page.goto(base + "options.html#Browser%20Sync");
  await page
    .getByRole("link", { name: "AI Chat History", exact: true })
    .first()
    .waitFor();
  const event = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export usage" }).click();
  const report = JSON.parse(
    await fs.readFile(await (await event).path(), "utf8"),
  );
  assert(
    report.groups.some((g) => g.name === "AI Chat History" && g.items >= 3),
  );
  assert.equal(
    report.used,
    report.groups.reduce((sum, g) => sum + g.bytes, 0),
  );
  assert.doesNotMatch(
    JSON.stringify(report),
    /Alpine|Favorites|mods\.|example\.org/,
  );
  console.log("Curated sync round trip and profile isolation passed");
}

async function checkFullStorage(page, base) {
  await page.goto(base + "chatgpt-history.html");
  await page.getByText("8 results").waitFor();
  const keys = await page.evaluate(async () => {
    const sync = chrome.storage.sync;
    const rows = {};
    let remaining = sync.QUOTA_BYTES - (await sync.getBytesInUse(null)) - 70;
    while (remaining > 60) {
      const k = "fixture-" + Object.keys(rows).length;
      const n = Math.min(7000, remaining - k.length - 2);
      rows[k] = "0".repeat(n);
      remaining -= k.length + 2 + n;
    }
    await sync.set(rows);
    return Object.keys(rows);
  });
  const link = page.locator(".history-row").filter({ hasText: "Moon" });
  await link.hover();
  await link.getByRole("button", { name: "Pin", exact: true }).click();
  await page.locator(".history-pin").filter({ hasText: "Moon" }).waitFor();
  await page.getByRole("button", { name: "Check sync" }).waitFor();
  await page.reload();
  await page.locator(".history-pin").filter({ hasText: "Moon" }).waitFor();
  await page.evaluate((keys) => chrome.storage.sync.remove(keys), keys);
  await page.goto(base + "options.html#AI%20Chat%20History");
  await page.getByRole("button", { name: "Sync now" }).click();
  await until(
    () =>
      page.evaluate(
        async (prefix) =>
          Object.entries(await chrome.storage.sync.get(null)).some(
            ([key, value]) =>
              key.startsWith(prefix) && value.entry?.title === "Moon",
          ),
        syncPrefix,
      ),
    "Retry did not sync local link",
  );
  console.log("Out-of-space retention and manual sync recovery passed");
}
async function checkScale(page, base) {
  await page.goto(base + "chatgpt-history.html");
  const count = 10000;
  await page.evaluate(async (count) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("mods.chat-history.personal", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction("links", "readwrite");
      const store = tx.objectStore("links");
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      for (let i = 1; i <= count; i++) {
        const slug = "legacy-" + i;
        store.put({
          id: "c:" + slug,
          url: "https://chatgpt.com/c/" + slug,
          title: "Research topic " + i,
          aliases: [],
          project: "",
          pin: false,
          folder: "",
          first: i,
          seen: i,
          opened: i,
          visits: 1,
          hidden: false,
        });
      }
    });
    db.close();
    await chrome.storage.local.set({
      "mods.chatHistory.revision.personal": "fixture",
    });
  }, count);
  await page.getByText("10008 results").waitFor();
  const list = page.locator("#history-list");
  const input = page.getByRole("searchbox", { name: "Search AI Chat History" });
  const top = (await input.boundingBox()).y;
  await list.evaluate((e) => {
    e.scrollTop = 268400;
  });
  await until(
    () =>
      page.evaluate(
        () =>
          Number(
            localStorage.getItem("mods.chatHistory.scroll.personal.page"),
          ) > 268000,
      ),
    "Scroll state not stored",
  );
  assert((await page.locator(".history-row").count()) <= 70);
  assert.equal((await input.boundingBox()).y, top);
  const anchor = await page.locator(".history-row").first().innerText();
  await page.reload();
  await page.getByText("10008 results").waitFor();
  await until(
    () => list.evaluate((el) => el.scrollTop > 268000),
    "Scroll state not restored",
  );
  await until(
    async () =>
      (await page.locator(".history-row").first().innerText()) === anchor,
    "Restored rows did not match",
  );
  await input.fill('"Research topic 9532"');
  await page.getByText("1 result", { exact: true }).waitFor();
  await input.press("Escape");
  await until(
    () => list.evaluate((el) => el.scrollTop > 268000),
    "Clearing a search lost the scroll position",
  );
  await input.press("ArrowDown");
  await page.locator("article[data-selected=true]").waitFor();
  for (let i = 0; i < 11; i++) await input.press("PageDown");
  const selected = page.locator("article[data-selected=true]");
  await selected.waitFor();
  assert((await selected.boundingBox()).y < (await page.viewportSize()).height);
  console.log(
    "10k legacy rows, scroll restore, keyboard navigation and bounded rendering passed",
  );
}
module.exports = {
  checkPanel,
  checkSync,
  checkTabs,
  checkFullStorage,
  checkScale,
  until,
};
