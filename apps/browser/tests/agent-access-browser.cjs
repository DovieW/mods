const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-agent-access-"));
  let context;
  try {
    const extension = path.resolve(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
    );
    context = await chromium.launchPersistentContext(root, {
      channel: "chromium",
      headless: true,
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
    });
    context.setDefaultTimeout(8000);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const page = await context.newPage();
    await page.goto(new URL("/agent-access.html?window=1", worker.url()).href);
    await page.evaluate(() => {
      let receive;
      window.agentReplies = [];
      window.agentRequest = (request) => receive(request);
      chrome.permissions.request = async () => true;
      chrome.runtime.connectNative = () => ({
        onDisconnect: { addListener() {} },
        onMessage: {
          addListener(listener) {
            receive = listener;
          },
        },
        postMessage(data) {
          if (data.action === "browser-agent") receive({ port: 43210 });
          else window.agentReplies.push(data);
        },
        disconnect() {
          window.agentDisconnected = true;
        },
      });
    });
    const request = (payload) =>
      page.evaluate((data) => window.agentRequest(data), payload);
    const reply = async (index) => {
      await page.waitForFunction((i) => window.agentReplies.length > i, index);
      return page.evaluate((i) => window.agentReplies[i], index);
    };
    await page.getByRole("button", { name: "Start pairing" }).click();
    await page.getByText("43210").waitFor();
    await request({ action: "list_tools" });
    assert.equal((await reply(0)).ok, false);
    const grant = {
      action: "request_access",
      agent: "Test agent",
      mode: "full",
      minutes: 10,
      actions: ["read"],
    };
    await request(grant);
    await page.getByRole("button", { name: "Deny", exact: true }).click();
    assert.equal((await reply(1)).ok, false);
    await request(grant);
    if (process.env.MODS_AGENT_ACCESS_SCREENSHOT)
      await page.screenshot({ path: process.env.MODS_AGENT_ACCESS_SCREENSHOT });
    await page.getByRole("radio", { name: /Full access/ }).check();
    await page.getByRole("spinbutton", { name: "Minutes" }).fill("1");
    await page.getByRole("button", { name: "Approve access" }).click();
    const approved = await reply(2);
    assert.equal(approved.mode, "full");
    assert.ok(
      approved.until > Date.now() && approved.until <= Date.now() + 60_000,
    );
    await request({ action: "list_tools" });
    const { tools } = await reply(3);
    assert.ok(tools.some(({ name }) => name === "mods_set_common_setting"));
    assert.ok(tools.some(({ name }) => name === "browser_list_tabs"));
    assert.ok(!tools.some(({ name }) => name === "page_devtools_command"));
    await request({
      action: "call_tool",
      name: "mods_set_common_setting",
      arguments: { change: { setting: "bookmarkSearchUrls", value: true } },
    });
    assert.equal((await reply(4)).ok, true);
    await request({
      action: "call_tool",
      name: "page_devtools_command",
      arguments: {},
    });
    assert.equal((await reply(5)).ok, false);
    await page.getByRole("button", { name: "Revoke access" }).click();
    assert.equal(await page.evaluate(() => window.agentDisconnected), true);
    console.log(
      "Agent access popup passed pre-approval denial, refusal, timed full access and revocation.",
    );
  } finally {
    await context?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
