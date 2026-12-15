const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mods-link-rules-"));
  const extension = path.join(profile, "extension");
  await fs.cp(
    process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
    extension,
    { recursive: true },
  );
  const manifestPath = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  // Supply the browser's permission in this disposable profile only.
  manifest.host_permissions = ["*://*/*"];
  await fs.writeFile(manifestPath, JSON.stringify(manifest));

  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    const destination = `http://localhost:${server.address().port}/target`;
    if (request.url === "/target") {
      response.end("<title>Destination</title>");
      return;
    }
    response.end(`<title>Source</title>
      <a href="${destination}"><span>Visit destination</span></a>
      <a href="${destination}" target="_blank">Site opens a new tab</a>
      <a href="${destination}" target="_blank" onclick="event.stopPropagation()">Site stops propagation</a>
      <a href="${destination}" target="_blank" onclick="event.preventDefault(); window.open(this.href)">Site opens its own tab</a>
      <a href="${destination}" onclick="event.preventDefault()">Site handles this click</a>`);
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        "--host-resolver-rules=MAP www.google.com ~NOTFOUND, MAP mail.google.com ~NOTFOUND",
        "--no-proxy-server",
      ],
    });
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;
    const endpoint = server.address().port;
    const base = `http://127.0.0.1:${endpoint}`;
    const target = `http://localhost:${endpoint}/target`;
    const route = "Link opening rules";
    const source = await context.newPage();
    const inbox = base + "/inbox/messages";
    await source.goto(inbox);
    const options = await context.newPage();
    await options.goto(`chrome-extension://${id}/options.html`);
    await options.getByRole("link", { name: route, exact: true }).click();
    await options.getByRole("heading", { name: route, exact: true }).waitFor();
    const registration = () =>
      worker.evaluate(async () =>
        (await chrome.scripting.getRegisteredContentScripts()).flatMap(
          (script) => script.matches,
        ),
      );
    assert.deepEqual(await registration(), []);
    const until = async (read, expected) => {
      let observed;
      for (let i = 0; i < 80; i++) {
        observed = await read();
        if (JSON.stringify(observed) === JSON.stringify(expected)) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.deepEqual(observed, expected);
    };
    const sourceName = (sourceText) =>
      options.getByRole("listitem").filter({ hasText: sourceText });
    const modeSelect = options.getByRole("combobox", {
      name: "Open in",
      exact: true,
    });
    const choices = options.getByRole("listbox");
    const choose = async (field, name) => {
      await options.getByRole("combobox", { name: field, exact: true }).click();
      await choices.getByRole("option", { name, exact: true }).click();
    };
    const save = async () => {
      await options.getByRole("button", { name: "Save rule" }).click();
      await options
        .getByRole("button", { name: "Add rule", exact: true })
        .waitFor();
    };
    const fill = async ({ origin, mode }) => {
      await options.getByLabel("Destination domain").fill("localhost");
      await options.getByLabel("Clicked from").fill(origin);
      await choose("Open in", mode);
      await save();
    };
    const create = async (draft) => {
      await options
        .getByRole("button", { name: "Add rule", exact: true })
        .click();
      await fill(draft);
    };
    const activeUrl = () =>
      worker.evaluate(
        async () =>
          (
            await chrome.tabs.query({ active: true, lastFocusedWindow: true })
          )[0].url,
      );
    const normalLink = source.getByRole("link", { name: "Visit destination" });
    const siteNewTab = source.getByRole("link", {
      name: "Site opens a new tab",
    });
    const newTab = async (link, clickOptions) => {
      await source.bringToFront();
      const created = context.waitForEvent("page");
      await link.click(clickOptions);
      const tab = await created;
      await tab.waitForURL(target);
      return tab;
    };
    const tabsAt = (sourceUrl) =>
      worker.evaluate(
        async ({ sourceUrl, target }) => {
          const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
          return {
            origin: tabs.find((tab) => tab.url === sourceUrl),
            opened: tabs.find((tab) => tab.url === target),
            pinned: tabs.filter((tab) => tab.pinned).map((tab) => tab.id),
            order: tabs.map((tab) => tab.id),
          };
        },
        { sourceUrl, target },
      );

    await options
      .getByRole("button", { name: "Add rule", exact: true })
      .click();
    const subdomains = options.getByRole("checkbox", {
      name: "Include destination subdomains",
    });
    await subdomains.press("Space");
    assert.equal(await subdomains.isChecked(), true);
    await options
      .getByText("Include destination subdomains", { exact: true })
      .click();
    assert.equal(await subdomains.isChecked(), false);
    assert.equal(
      await options.getByRole("heading", { name: "Add a rule" }).count(),
      1,
    );
    await modeSelect.press("Enter");
    await choices.waitFor();
    await options.waitForFunction(
      () => document.activeElement?.textContent === "New tab in the background",
    );
    await options.keyboard.press("ArrowDown");
    await options.waitForFunction(
      () => document.activeElement?.textContent === "Current tab",
    );
    await options.keyboard.press("Enter");
    await choices.waitFor({ state: "hidden" });
    await modeSelect.getByText("Current tab", { exact: true }).waitFor();
    await fill({
      origin: "127.0.0.1/inbox",
      mode: "New tab in the background",
    });
    const scoped = sourceName("127.0.0.1/inbox");
    const editPlacement = async (changes) => {
      await options.bringToFront();
      await scoped
        .getByRole("button", { name: "Edit rule for localhost" })
        .click();
      for (const [label, value] of Object.entries(changes))
        await choose(label, value);
      await save();
    };
    await scoped.getByText("New tab in the background").waitFor();
    await until(registration, ["*://127.0.0.1/*"]);
    await scoped
      .getByRole("button", { name: "Allow site access" })
      .waitFor({ state: "hidden" });

    // Exercises on-demand injection into a source already open before Save.
    const background = await newTab(normalLink);
    await until(activeUrl, inbox);
    const ordinary = await tabsAt(inbox);
    assert.equal(ordinary.opened.index, ordinary.origin.index + 1);
    assert.equal(ordinary.opened.pinned, false);
    await background.close();
    assert.equal(source.url(), inbox);

    const neighborOpened = context.waitForEvent("page");
    const neighbor = await worker.evaluate(async (origin) => {
      return chrome.tabs.create({
        windowId: origin.windowId,
        index: origin.index + 1,
        active: false,
        url: "about:blank",
      });
    }, ordinary.origin);
    await neighborOpened;
    await worker.evaluate(
      async ([origin, neighbor]) => {
        await chrome.tabs.update(origin, { pinned: true });
        await chrome.tabs.update(neighbor, { pinned: true });
      },
      [ordinary.origin.id, neighbor.id],
    );
    const fromPinned = await newTab(normalLink);
    await until(activeUrl, inbox);
    const pinned = await tabsAt(inbox);
    assert.deepEqual(pinned.pinned, [ordinary.origin.id, neighbor.id]);
    assert.equal(pinned.opened.index, pinned.pinned.length);
    assert.equal(pinned.opened.pinned, false);
    await fromPinned.close();

    await editPlacement({ Pinning: "Match the source tab" });
    const inheritingPin = await newTab(normalLink);
    await until(activeUrl, inbox);
    const inheritedPin = await tabsAt(inbox);
    assert.deepEqual(inheritedPin.pinned, [
      ordinary.origin.id,
      inheritedPin.opened.id,
      neighbor.id,
    ]);
    await inheritingPin.close();
    await editPlacement({ Pinning: "Unpinned" });

    const group = await worker.evaluate(
      async ([origin, neighbor]) => {
        await chrome.tabs.update(origin, { pinned: false });
        await chrome.tabs.update(neighbor, { pinned: false });
        const tab = await chrome.tabs.get(origin);
        await chrome.tabs.move(neighbor, { index: tab.index + 1 });
        return chrome.tabs.group({ tabIds: [origin, neighbor] });
      },
      [ordinary.origin.id, neighbor.id],
    );
    const fromGroup = await newTab(normalLink);
    await until(activeUrl, inbox);
    const grouped = await tabsAt(inbox);
    assert.equal(grouped.opened.index, grouped.origin.index + 1);
    assert.equal(grouped.opened.groupId, group);
    await fromGroup.close();

    await editPlacement({ "Tab group": "Keep outside groups" });
    const besideGroup = await newTab(normalLink);
    const outside = await tabsAt(inbox);
    assert.equal(outside.opened.groupId, -1);
    assert.equal(outside.opened.index, outside.order.indexOf(neighbor.id) + 1);
    await besideGroup.close();

    await editPlacement({
      "Tab group": "Use the source tab’s group",
      "Tab placement": "At the end",
    });
    const atGroupEnd = await newTab(normalLink);
    const groupEnd = await tabsAt(inbox);
    assert.equal(groupEnd.opened.groupId, group);
    assert.equal(
      groupEnd.opened.index,
      groupEnd.order.indexOf(neighbor.id) + 1,
    );
    await atGroupEnd.close();

    await editPlacement({ "Tab placement": "At the beginning" });
    const atGroupStart = await newTab(normalLink);
    const groupStart = await tabsAt(inbox);
    assert.equal(groupStart.opened.groupId, group);
    assert.equal(groupStart.opened.index, groupStart.origin.index - 1);
    await atGroupStart.close();
    await until(activeUrl, inbox);
    await worker.evaluate(
      async ({ origin, neighbor }) => {
        await chrome.tabs.ungroup([origin, neighbor]);
        await chrome.tabs.remove(neighbor);
      },
      { origin: ordinary.origin.id, neighbor: neighbor.id },
    );

    await editPlacement({ Pinning: "Pinned" });
    const atPinnedStart = await newTab(normalLink);
    const pinnedStart = await tabsAt(inbox);
    assert.equal(pinnedStart.opened.index, 0);
    assert.equal(pinnedStart.opened.pinned, true);
    assert.equal(pinnedStart.opened.groupId, -1);
    await atPinnedStart.close();

    await editPlacement({
      Pinning: "Unpinned",
      "Tab group": "Follow Chrome",
      "Tab placement": "At the end",
    });
    const atEnd = await newTab(normalLink);
    const end = await tabsAt(inbox);
    assert.equal(end.opened.index, end.order.length - 1);
    assert.equal(end.opened.pinned, false);
    await atEnd.close();

    await editPlacement({ "Tab placement": "Before the source tab" });
    const beforeOrigin = await newTab(normalLink);
    const preceding = await tabsAt(inbox);
    assert.equal(preceding.opened.index, preceding.origin.index - 1);
    await beforeOrigin.close();
    await editPlacement({ "Tab placement": "Next to the source tab" });

    for (const name of ["Site stops propagation", "Site opens its own tab"]) {
      const before = context.pages().length;
      const opened = await newTab(source.getByRole("link", { name }));
      await until(activeUrl, inbox);
      assert.equal(context.pages().length, before + 1);
      await opened.close();
    }

    await source.goto(base + "/elsewhere");
    await normalLink.click();
    await source.waitForURL(target);
    await source.goto(inbox);

    if (process.env.MODS_LINK_RULES_PERF) {
      const warm = { native: [], routed: [] };
      for (let i = 0; i < 16; i++) {
        for (const mode of ["native", "routed"]) {
          const click = mode === "native" ? { modifiers: ["Control"] } : {};
          await source.bringToFront();
          const started = performance.now();
          const opened = context.waitForEvent("page");
          await normalLink.click(click);
          const tab = await opened;
          await tab.waitForURL(target);
          const elapsed = performance.now() - started;
          if (i > 0) warm[mode].push(elapsed);
          await tab.close();
        }
      }
      const percentile = (list, p) =>
        list.sort((a, b) => a - b)[Math.ceil(list.length * p) - 1];
      console.log(
        JSON.stringify({
          browser: context.browser().version(),
          pairs: 15,
          clickToDestinationMs: Object.fromEntries(
            Object.entries(warm).map(([mode, times]) => [
              mode,
              { p50: percentile(times, 0.5), p95: percentile(times, 0.95) },
            ]),
          ),
        }),
      );
    }

    await create({ origin: "", mode: "New tab and switch to it" });
    const global = sourceName("From any website");
    await global.getByText("New tab and switch to it").waitFor();
    await until(registration, ["*://*/*"]);

    const overriding = await newTab(normalLink);
    await until(activeUrl, inbox);
    await overriding.close();

    await source.goto(base + "/elsewhere");
    const foreground = await newTab(normalLink);
    await until(activeUrl, target);
    const inFront = await tabsAt(base + "/elsewhere");
    assert.equal(inFront.opened.index, inFront.origin.index + 1);
    assert.equal(inFront.opened.pinned, false);
    await foreground.close();
    assert.equal(source.url(), base + "/elsewhere");

    await scoped
      .getByRole("button", { name: "Edit rule for localhost" })
      .click();
    await fill({ origin: "127.0.0.1/inbox", mode: "Current tab" });
    await scoped.getByText("Current tab", { exact: true }).waitFor();
    await source.goto(inbox);
    const native = await newTab(siteNewTab, { modifiers: ["Control"] });
    await native.close();
    assert.equal(source.url(), inbox);
    await source.bringToFront();
    const pageCount = context.pages().length;
    await siteNewTab.click();
    await source.waitForURL(target);
    assert.equal(context.pages().length, pageCount);
    await source.goBack();
    assert.equal(source.url(), inbox);

    // Same-document SPA path change must select the rule for the new URL.
    await source.evaluate(() => history.replaceState({}, "", "/elsewhere"));
    const fromSpa = await newTab(normalLink);
    await until(activeUrl, target);
    await fromSpa.close();

    await source.bringToFront();
    const before = context.pages().length;
    const prevented = await source.getByRole("link", {
      name: "Site handles this click",
    });
    await prevented.click();
    assert.equal(context.pages().length, before);
    assert.equal(source.url(), base + "/elsewhere");

    await global
      .getByRole("button", { name: "Remove rule for localhost" })
      .click();
    await until(registration, ["*://127.0.0.1/*"]);
    await scoped
      .getByRole("button", { name: "Remove rule for localhost" })
      .click();
    await options.getByText("No rules yet.").waitFor();
    await until(registration, []);
    await source.goto(inbox);
    const afterRemoval = await newTab(siteNewTab);
    await afterRemoval.close();
    assert.equal(source.url(), inbox);

    // Mock the mailbox and inspect the address Chrome opens for the safety check.
    const gmailInbox = "https://mail.google.com/mail/u/0/#inbox";
    const safety = new URL("https://www.google.com/url");
    safety.searchParams.set("q", target);
    safety.searchParams.set("source", "gmail");
    await context.route("https://mail.google.com/**", (request) =>
      request.fulfill({
        contentType: "text/html",
        body: `<a href="${target}" data-saferedirecturl="${safety.href.replaceAll("&", "&amp;")}" onclick="event.preventDefault(); window.open(this.dataset.saferedirecturl)">Protected newsletter link</a>
        <a href="${safety.href.replaceAll("&", "&amp;")}" target="_blank">Already wrapped link</a>`,
      }),
    );
    await create({
      origin: "https://mail.google.com",
      mode: "New tab in the background",
    });
    await until(registration, ["https://mail.google.com/*"]);
    await source.goto(gmailInbox);
    await options.evaluate((protectedUrl) => {
      const tabs = new Set();
      const record = (tab) => {
        if (tab.pendingUrl !== protectedUrl && tab.url !== protectedUrl) return;
        tabs.add(tab.id);
        document.body.dataset.protectedTabs = String(tabs.size);
      };
      chrome.tabs.onCreated.addListener(record);
      chrome.tabs.onUpdated.addListener((_id, _change, tab) => record(tab));
    }, safety.href);
    for (const [index, name] of [
      "Protected newsletter link",
      "Already wrapped link",
    ].entries()) {
      await source.bringToFront();
      const opened = context.waitForEvent("page");
      await source.getByRole("link", { name }).click();
      const tab = await opened;
      await options.waitForFunction(
        (expected) => Number(document.body.dataset.protectedTabs) === expected,
        index + 1,
        { timeout: 6_000 },
      );
      await until(activeUrl, gmailInbox);
      await tab.close();
    }
    console.log(
      "PASS link opening rules, source-relative placement, focus, site handlers, Gmail safety redirects, SPA paths, manual overrides and removal",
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
