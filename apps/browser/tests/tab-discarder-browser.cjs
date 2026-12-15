const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const profile = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-tab-discarder-"),
  );
  const extension = path.resolve(".output/chrome-mv3");
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<title>${request.url.slice(1)}</title><p>Fixture</p>`);
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const primary = `http://127.0.0.1:${port}`;
    const other = `http://localhost:${port}`;
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      viewport: null,
      args: [
        "--no-proxy-server",
        "--host-resolver-rules=MAP *.test 127.0.0.1",
        "--enable-features=AllowDevtoolsConnectedDiscard",
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
    });
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const source = context.pages()[0];
    await source.goto(primary + "/starting");
    const page = await context.newPage();
    const fixture = await worker.evaluate(
      async ({ primary, other }) => {
        const starting = (
          await chrome.tabs.query({ windowType: "normal" })
        ).find((tab) => tab.url === primary + "/starting");
        const pinned = await chrome.tabs.create({
          windowId: starting.windowId,
          url: primary + "/pinned",
          pinned: true,
          active: false,
        });
        const changed = await chrome.tabs.create({
          windowId: starting.windowId,
          url: primary + "/changed",
          active: false,
        });
        const second = await chrome.windows.create({
          url: [other + "/second-active", other + "/second-grouped"],
        });
        const [active, background] = await chrome.tabs.query({
          windowId: second.id,
        });
        const group = await chrome.tabs.group({ tabIds: background.id });
        await chrome.tabGroups.update(group, { title: "Fixture group" });
        return {
          ids: [starting.id, pinned.id, changed.id, active.id, background.id],
          changed: changed.id,
          second: second.id,
          options: chrome.runtime.getURL(
            `options.html?sourceTab=${starting.id}#Tab%20Discarder`,
          ),
        };
      },
      { primary, other },
    );
    await page.goto(fixture.options);
    await page.bringToFront();
    await page.waitForFunction(async (ids) => {
      const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
      return tabs.every((tab) => tab.status === "complete" && !tab.pendingUrl);
    }, fixture.ids);
    await page.getByRole("button", { name: "Refresh tab list" }).click();
    const rows = page.getByRole("list", { name: "Matching tabs" });
    const choose = async (field, name) => {
      await page.getByRole("combobox", { name: field, exact: true }).click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    await rows.getByRole("button", { name: /starting/ }).waitFor();
    assert.equal(
      await rows
        .getByRole("checkbox", { name: "Select starting" })
        .isDisabled(),
      true,
    );
    assert.equal(
      await rows.getByRole("checkbox", { name: "Select pinned" }).isDisabled(),
      true,
    );
    await page
      .getByRole("searchbox", { name: "Domain", exact: true })
      .fill("localhost");
    await rows.getByRole("button", { name: /second-active/ }).waitFor();
    assert.equal(await rows.getByRole("listitem").count(), 2);
    await choose("Tab group", "Fixture group");
    assert.equal(await rows.getByRole("listitem").count(), 1);
    await choose("Tab group", "All groups");
    await choose("Window", "This window");
    assert.equal(await rows.getByRole("listitem").count(), 0);
    await choose("Window", "All windows");
    await page.getByRole("searchbox", { name: "Domain", exact: true }).fill("");
    await page
      .getByRole("searchbox", { name: "URL", exact: true })
      .fill(other + "/second-grouped");
    await choose("URL match", "Exact URL");
    assert.equal(await rows.getByRole("listitem").count(), 1);
    await page.getByRole("searchbox", { name: "URL", exact: true }).fill("");
    await page
      .getByRole("searchbox", { name: "Title contains", exact: true })
      .fill("start");
    assert.equal(await rows.getByRole("listitem").count(), 1);
    await page
      .getByRole("searchbox", { name: "Title contains", exact: true })
      .fill("");
    await page
      .getByRole("checkbox", { name: "Include current and active tabs" })
      .check();
    await page.getByRole("checkbox", { name: "Include pinned tabs" }).check();
    await rows.getByRole("checkbox", { name: "Select starting" }).check();
    await page
      .getByRole("button", { name: "Discard selected (1)", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Clear selection" }).click();
    await page.getByRole("button", { name: "Select all eligible" }).click();
    await worker.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), {
      id: fixture.changed,
      url: primary + "/new-page",
    });
    await page.waitForFunction(
      async ({ id, url }) => {
        const tab = await chrome.tabs.get(id);
        return tab.url === url && tab.status === "complete" && !tab.pendingUrl;
      },
      { id: fixture.changed, url: primary + "/new-page" },
    );
    await page
      .getByRole("button", { name: "Discard selected (5)", exact: true })
      .click();
    await page.getByText("Discarded 4 tabs.", { exact: true }).waitFor();
    await page.getByText("Changed or moved (1)", { exact: true }).waitFor();
    const actual = await worker.evaluate(() =>
      chrome.tabs.query({ windowType: "normal" }),
    );
    const discarded = actual.filter((tab) => tab.discarded);
    assert.deepEqual(discarded.map((tab) => new URL(tab.url).pathname).sort(), [
      "/pinned",
      "/second-active",
      "/second-grouped",
      "/starting",
    ]);
    assert.equal(
      discarded.find((tab) => tab.url.endsWith("/pinned")).pinned,
      true,
    );
    assert.ok(
      discarded.find((tab) => tab.url.endsWith("/second-grouped")).groupId >= 0,
    );
    assert.match(
      actual.find((tab) => tab.windowId === fixture.second && tab.active).url,
      /^chrome:\/\/newtab/,
    );
    assert.equal(
      actual.find((tab) => tab.id === fixture.changed).discarded,
      false,
    );
    console.log(
      "PASS Tab Discarder filters, custom selection, foreground and pinned unload, and navigation recheck",
    );

    const domainTabs = await worker.evaluate(async (port) => {
      const primary = `http://work.test:${port}`;
      const first = await chrome.windows.create({ url: primary + "/source" });
      const [source] = await chrome.tabs.query({ windowId: first.id });
      const subdomain = await chrome.tabs.create({
        windowId: first.id,
        active: false,
        url: `http://docs.work.test:${port}/nested`,
      });
      const second = await chrome.windows.create({ url: primary + "/second" });
      const [matching] = await chrome.tabs.query({ windowId: second.id });
      await chrome.windows.update(first.id, { focused: true });
      return {
        source: source.id,
        matching: matching.id,
        subdomain: subdomain.id,
      };
    }, port);
    const waitLoaded = (ids) =>
      page.waitForFunction(async (ids) => {
        const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
        return tabs.every(
          (tab) =>
            tab.status === "complete" && !tab.discarded && !tab.pendingUrl,
        );
      }, ids);
    await waitLoaded([
      domainTabs.source,
      domainTabs.matching,
      domainTabs.subdomain,
    ]);
    const run = (command) =>
      page.evaluate(
        (command) =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "run-command",
            command,
          }),
        command,
      );
    const sourceUrl = `http://work.test:${port}/source`;
    const matchingUrl = `http://work.test:${port}/second`;
    const subdomainUrl = `http://docs.work.test:${port}/nested`;
    const waitForCurrent = (url) =>
      page.waitForFunction(
        async (url) => {
          const [active] = await chrome.tabs.query({
            active: true,
            lastFocusedWindow: true,
            windowType: "normal",
          });
          return (
            active?.url === url &&
            active.status === "complete" &&
            !active.pendingUrl
          );
        },
        url,
        { timeout: 8000 },
      );
    const tabAt = (url) =>
      worker.evaluate(async (url) => {
        const tabs = await chrome.tabs.query({ windowType: "normal" });
        return tabs.find((tab) => tab.url === url);
      }, url);
    await waitForCurrent(sourceUrl);
    assert.deepEqual(await run("discard-domain-tabs"), { ok: true });
    const sourceTab = await tabAt(sourceUrl);
    assert.equal(sourceTab.discarded, true);
    assert.equal((await tabAt(matchingUrl)).discarded, true);
    assert.equal((await tabAt(subdomainUrl)).discarded, false);
    const newSourceUrl = `http://work.test:${port}/new-source`;
    await worker.evaluate(
      (url) => chrome.windows.create({ url, focused: true }),
      newSourceUrl,
    );
    await waitForCurrent(newSourceUrl);
    assert.deepEqual(await run("discard-domain-and-subdomain-tabs"), {
      ok: true,
    });
    assert.equal((await tabAt(newSourceUrl)).discarded, true);
    assert.equal((await tabAt(subdomainUrl)).discarded, true);
    console.log(
      "PASS domain unload actions across windows with explicit subdomain matching",
    );
    const largeList = await context.newPage();
    await largeList.addInitScript(() => {
      if (location.protocol !== "chrome-extension:") return;
      const query = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async (filter) => {
        const tabs = await query(filter);
        if (filter.windowType !== "normal") return tabs;
        const self = await chrome.tabs.getCurrent();
        return Array.from({ length: 1000 }, (_, offset) => {
          const name = String(1000 - offset).padStart(4, "0");
          return {
            id: 5000 + offset,
            autoDiscardable: true,
            windowId: self.windowId,
            groupId: -1,
            title: "Synthetic " + name,
            url: "https://fixture.test/" + name,
            active: false,
            discarded: false,
            incognito: false,
            status: "complete",
          };
        });
      };
    });
    await largeList.goto(fixture.options);
    const list = largeList.getByRole("list", { name: "Matching tabs" });
    await list.getByRole("button", { name: /Synthetic 1000/ }).waitFor();
    assert.ok((await list.getByRole("listitem").count()) <= 18);
    await largeList.getByRole("combobox", { name: "Sort by" }).click();
    await largeList.getByRole("option", { name: "Tab title" }).click();
    await list.getByRole("checkbox", { name: "Select Synthetic 0001" }).check();
    const viewport = largeList.locator(".discard-viewport");
    await viewport.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await list.getByRole("checkbox", { name: "Select Synthetic 1000" }).check();
    await largeList
      .getByRole("button", { name: "Discard selected (2)" })
      .waitFor();
    await viewport.evaluate((element) => {
      element.scrollTop = 0;
    });
    assert.ok(
      await list
        .getByRole("checkbox", { name: "Select Synthetic 0001" })
        .isChecked(),
    );
    assert.ok((await list.getByRole("listitem").count()) <= 18);
    console.log(
      "PASS Tab Discarder sorts 1,000 rows and preserves offscreen selection",
    );
  } finally {
    await context?.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
