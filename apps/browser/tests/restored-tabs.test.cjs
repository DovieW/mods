const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate } = require("node:timers/promises");
const { createHarness } = require("./chrome-mock.cjs");
const { moduleCode } = require("./module-harness.cjs");

const key = "mods.pauseRestoredTabs.v1";
const original = "https://example.test/article?view=full#paragraph";

test("startup pauses a confirmed selected restore after its load finishes and rechecks tab ownership, URL, and capture", async () => {
  const h = createHarness({
    tabs: [
      { id: 1, active: true, url: original, lastAccessed: Date.now() },
      { id: 2, url: original, status: "loading", pendingUrl: original },
      { id: 3, url: original, status: "unloaded" },
      { id: 4, url: original, status: "unloaded" },
      { id: 5, url: original, status: "unloaded" },
      { id: 6, url: "", pendingUrl: original, status: "loading" },
      { id: 7, url: original, lastAccessed: Date.now() },
    ],
  });
  const { chrome } = h;
  chrome.tabs.onCreated = chrome.runtime.onConnect;
  chrome.storage.local.onChanged = chrome.storage.onChanged;
  chrome.tabCapture = {
    async getCapturedTabs() {
      return [{ tabId: 4, status: "pending" }];
    },
  };
  await chrome.storage.local.set({ [key]: true });
  const get = chrome.tabs.get;
  chrome.tabs.get = async (id) => {
    const tab = await get(id);
    if (id === 2) return { ...tab, pendingUrl: original + "-different" };
    if (id === 3) return { ...tab, windowId: 2 };
    if (id === 5) return { ...tab, mutedInfo: { reason: "capture" } };
    return tab;
  };
  h.context.crypto = globalThis.crypto;
  h.evaluate(moduleCode("src/features/performance/adapters/restored-tabs.ts"));
  h.evaluate("registerRestoredTabs(chrome)");
  chrome.runtime.onStartup.fire();
  chrome.tabs.onCreated.fire({
    ...(await get(1)),
    status: "unloaded",
    lastAccessed: Date.now() - 60_000,
  });

  await setImmediate();
  assert.deepEqual(
    h.calls.filter(([method]) => method === "update").map(([, id]) => id),
    [1],
  );
  const marker = h.tabs[0].url;
  assert.match(marker, /^chrome:\/\/newtab\/#mods-paused:[0-9a-f-]{36}$/);
  const token = marker.split(":").at(-1);
  const lookup = chrome.runtime.onMessage.listeners.at(-1);
  const request = { type: "mods.performance.pausedTab.address", token };
  const sender = {
    id: chrome.runtime.id,
    frameId: 0,
    tab: { id: 1 },
    url: chrome.runtime.getURL("newtab.html") + "#mods-paused:" + token,
  };
  assert.equal(
    lookup(request, { ...sender, frameId: 1 }, () => {}),
    undefined,
  );
  assert.equal(
    lookup(
      request,
      { ...sender, url: chrome.runtime.getURL("options.html") },
      () => {},
    ),
    undefined,
  );
  assert.equal(
    await new Promise((resolve) =>
      lookup(request, { ...sender, tab: { id: 7 } }, resolve),
    ),
    null,
  );
  assert.equal(
    await new Promise((resolve) => lookup(request, sender, resolve)),
    original,
  );

  // A competing override cannot read the destination and gets rolled back
  // after Chrome reports its committed marker with a different extension URL.
  chrome.runtime.getContexts = async () => [];
  const foreign = "chrome-extension://other/newtab.html#mods-paused:" + token;
  Object.assign(h.tabs[0], { url: foreign, status: "complete" });
  chrome.tabs.onUpdated.fire(1, { url: foreign }, h.tabs[0]);
  await setImmediate();
  assert.equal(h.tabs[0].url, original);
});
