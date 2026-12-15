const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const profileKey = "mods.settingsProfiles.v1";
const rulesKey = "mods.urlRules.v1";
const pinKey = "mods.pinRules.v1";
const syncedPrefix = "mods.sharedProfile.v1.";
const preferenceKey = "tabSwitchingV1-pauseMs";
const privateKey = "mods.rdp.preferences";
const observerKey = "mods.pageObserver.youtube-autoplay";
const coverageKey = "mods.settingsProfiles.portableSettings.v2";
const recoveryKey = "mods.settingsProfiles.recovery.v1";
const dailyAlarm = "browser-mods-profile-snapshot";
const popupItems = "mods.ui.v1.popupItems";
const popupModes = "mods.ui.v1.popupModes";
const legacyRuleId = "11111111-1111-4111-8111-111111111111";

async function until(read, expected) {
  const end = Date.now() + 9_000;
  while (Date.now() < end) {
    const result = await read();
    if (expected(result)) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail("The expected profile state did not take effect.");
}

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-profiles-"));
  const server = http.createServer((_request, response) => {
    response.setHeader("cache-control", "no-store");
    response.end("<title>Profile rules fixture</title>");
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const extension = path.join(root, "extension");
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    // Give this disposable profile only the fixture grant. Chrome's site
    // permission dialog cannot be approved in a headless browser.
    const manifestPath = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    manifest.host_permissions = [
      ...(manifest.host_permissions ?? []),
      "*://127.0.0.1/*",
      "https://chatgpt.com/*",
    ];
    await fs.writeFile(manifestPath, JSON.stringify(manifest));

    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        viewport: { width: 1200, height: 880 },
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    context.setDefaultTimeout(9_000);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const options = await context.newPage();
    const optionsUrl = `chrome-extension://${new URL(worker.url()).hostname}/options.html`;
    const readStorage = (keys) =>
      options.evaluate((names) => chrome.storage.local.get(names), keys);
    const getState = async () => (await readStorage(profileKey))[profileKey];
    const getSnapshots = async () =>
      (await readStorage(recoveryKey))[recoveryKey] ?? [];
    const getShared = () =>
      options.evaluate(() => chrome.storage.sync.get(null));
    await options.goto(optionsUrl);
    await options.evaluate(
      async ({
        rulesKey,
        pinKey,
        preferenceKey,
        privateKey,
        legacyRuleId,
        base,
      }) => {
        const scope = {
          scope: "exact",
          subdomains: false,
          exceptions: [],
          enabled: true,
        };
        localStorage.setItem(
          "new-tab-background",
          JSON.stringify({ color: "github-dark" }),
        );
        await chrome.storage.sync.set({ [preferenceKey]: 450 });
        await chrome.storage.local.set({
          [rulesKey]: [
            {
              ...scope,
              id: legacyRuleId,
              kind: "redirect",
              source: base + "/start",
              destination: base + "/personal",
            },
          ],
          [pinKey]: [
            {
              ...scope,
              id: crypto.randomUUID(),
              source: base + "/pin",
              onLoad: true,
              onActivate: false,
            },
          ],
          [privateKey]: {
            portal: { account: "private@example.test" },
            enabled: false,
          },
        });
      },
      { rulesKey, pinKey, preferenceKey, privateKey, legacyRuleId, base },
    );
    const providerPage = "#Page%20rules%7Cscript-explanations";
    const provider = options.getByRole("region", {
      name: "AI provider settings",
    });
    const deviceKey = provider.getByText(
      "Key saved on this device for api.openai.com.",
      { exact: true },
    );
    await options.goto(optionsUrl + providerPage);
    await provider
      .getByLabel("API key", { exact: true })
      .fill("fixture-legacy-device-key");
    await provider.getByRole("button", { name: "Save API key" }).click();
    await deviceKey.waitFor();
    assert.equal(await getState(), undefined);
    await options.goto(optionsUrl + "#Profiles");
    await options.getByRole("link", { name: "Edit Personal" }).waitFor();
    let state = await getState();
    const personal = state.profiles[0].id;
    const daily = await until(getSnapshots, (entries) => entries.length === 1);
    assert.equal(daily[0].reason, "daily");
    assert.equal(daily[0].profile.id, personal);
    assert.equal(daily[0].profile.values[preferenceKey], 450);
    const alarm = await options.evaluate(
      (name) => chrome.alarms.get(name),
      dailyAlarm,
    );
    assert.equal(alarm.periodInMinutes, 1440);
    assert.deepEqual(state.enabled, [personal]);
    assert.equal(state.override, personal);
    assert.equal(state.profiles[0].values[preferenceKey], 450);
    assert.equal(
      state.profiles[0].values["mods.newTab.background.v1"].color,
      "github-dark",
    );
    assert.equal(
      state.profiles[0].values[privateKey].portal.account,
      "private@example.test",
    );
    assert.equal(
      Object.keys(await getShared()).filter((key) =>
        key.startsWith(syncedPrefix),
      ).length,
      0,
    );
    await options.goto(
      optionsUrl + `?settingsProfile=${personal}` + providerPage,
    );
    await deviceKey.waitFor();
    await options.reload();
    await deviceKey.waitFor();
    await options.goto(optionsUrl + "#Profiles");
    await options.getByLabel("Profile name").fill("Work");
    await options.getByRole("button", { name: "Create profile" }).click();
    await options.getByRole("link", { name: "Edit Work" }).waitFor();
    const work = (await getState()).profiles[1].id;
    assert.deepEqual((await getState()).profiles[1].values, {});
    if (process.env.MODS_PROFILES_SCREENSHOT)
      await options.screenshot({ path: process.env.MODS_PROFILES_SCREENSHOT });
    await options.getByRole("link", { name: "Edit Work" }).click();
    await options.waitForURL(
      (url) => url.searchParams.get("settingsProfile") === work,
    );
    await options.goto(optionsUrl + `?settingsProfile=${work}` + providerPage);
    await provider
      .getByText("No key saved for api.openai.com.", { exact: true })
      .waitFor();
    await options.goto(optionsUrl + `?settingsProfile=${work}#URL%20rules`);
    await options
      .getByText("Editing", { exact: false })
      .filter({ hasText: "Work" })
      .last()
      .waitFor();
    await options.getByText("No URL rules yet.").waitFor();
    await options.getByRole("button", { name: "Add redirect" }).click();
    await options
      .getByRole("combobox", { name: "URL rule match type", exact: true })
      .click();
    await options
      .getByRole("option", { name: "Exact URL", exact: true })
      .click();
    await options.getByLabel("Matching URL").fill(base + "/start");
    await options.getByLabel("Destination URL").fill(base + "/work");
    await options.getByRole("button", { name: "Save URL rule" }).click();
    await options.getByText("URL rule saved.").waitFor();
    let rules = (await readStorage(rulesKey))[rulesKey];
    assert.equal(rules.length, 1);
    assert.equal(rules[0].destination, base + "/personal");
    await options.goto(optionsUrl + `?settingsProfile=${work}#Tab%20switching`);
    const duration = options.getByRole("spinbutton");
    assert.equal(await duration.inputValue(), "0.45");
    await duration.fill("0.8");
    await duration.dispatchEvent("change");
    await until(
      getState,
      ({ profiles }) => profiles[1].values[preferenceKey] === 800,
    );
    assert.equal(
      (await readStorage("mods.effectiveSync.v1." + preferenceKey))[
        "mods.effectiveSync.v1." + preferenceKey
      ],
      450,
    );
    await options.goto(optionsUrl + `?settingsProfile=${work}#Profiles`);
    await options.getByRole("checkbox", { name: "Enable Work" }).click();
    await options.getByRole("radio", { name: "Use Work as override" }).click();
    await until(getState, ({ override }) => override === work);
    rules = (await readStorage(rulesKey))[rulesKey];
    assert.equal(rules.length, 2);
    assert.equal(
      (await readStorage("mods.effectiveSync.v1." + preferenceKey))[
        "mods.effectiveSync.v1." + preferenceKey
      ],
      800,
    );
    assert.equal(rules[0].destination, base + "/work");
    assert.equal((await readStorage(pinKey))[pinKey].length, 1);
    const getRedirects = () =>
      options.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
    await until(getRedirects, (results) =>
      results.some((rule) => rule.action.redirect?.url === base + "/work"),
    );
    const tab = await context.newPage();
    await tab.goto(base + "/start");
    assert.equal(tab.url(), base + "/work");

    // Sharing Personal explicitly excludes the locally configured work account.
    const personalRow = options
      .getByRole("listitem")
      .filter({ has: options.getByRole("link", { name: "Edit Personal" }) });
    await personalRow.getByRole("button", { name: "Sync profile" }).click();
    await personalRow.getByRole("button", { name: "Share profile" }).click();
    let synced = await until(
      getShared,
      (keys) => !!keys[syncedPrefix + personal + ".0"],
    );
    let header = synced[syncedPrefix + personal];
    let snapshot = Buffer.from(
      Array.from(
        { length: header.count },
        (_, i) => synced[syncedPrefix + personal + "." + i].chunk,
      ).join(""),
      "base64",
    ).toString("utf8");
    assert.equal(snapshot.includes("private@example.test"), false);
    assert.deepEqual(JSON.parse(snapshot).values[privateKey], {
      enabled: false,
    });

    // Upgrade a browser where the observer preferences had not been collected.
    await options.evaluate(
      async ({ coverageKey, observerKey }) => {
        await chrome.storage.local.remove(coverageKey);
        await chrome.storage.local.set({
          [observerKey]: true,
          "mods.webmcp.muted.example.test": true,
        });
      },
      { coverageKey, observerKey },
    );
    await options.reload();
    await until(
      getState,
      ({ profiles }) => profiles[0].values[observerKey] === true,
    );
    const migrated = await getShared();
    const migratedSnapshot = JSON.parse(
      Buffer.from(
        migrated[syncedPrefix + personal + ".0"].chunk,
        "base64",
      ).toString("utf8"),
    );
    assert.equal(migratedSnapshot.values[observerKey], true);
    assert.equal(
      migratedSnapshot.values["mods.webmcp.muted.example.test"],
      true,
    );

    // Simulate a Chrome Sync delivery and a new receiver with an independent
    // device selection. Header-only delivery must leave a working state.
    const peer = "22222222-2222-4222-8222-222222222222";
    const revision = "fixture-peer-snapshot";
    const peerHeader = syncedPrefix + peer;
    await options.evaluate(
      ({ peerHeader, revision }) =>
        chrome.storage.sync.set({
          [peerHeader]: { revision, count: 1 },
        }),
      { peerHeader, revision },
    );
    assert.equal(
      (await getState()).profiles.some(({ id }) => id === peer),
      false,
    );
    await options.evaluate(
      ({ peerHeader, revision, chunk }) =>
        chrome.storage.sync.set({
          [peerHeader + ".0"]: { revision, chunk },
        }),
      {
        peerHeader,
        revision,
        chunk: Buffer.from(
          JSON.stringify({
            id: peer,
            name: "Other browser",
            shared: true,
            values: {
              [preferenceKey]: 500,
              [privateKey]: {
                portal: { account: "discard@example.test" },
                autoDownload: false,
              },
              [popupItems]: ["screenshot-tools", "copy-url"],
              "mods.autoDark.siteStyles.v1": {
                "mail.google.com": [
                  { selector: ".bog", property: "color", value: "link" },
                ],
              },
              [popupModes]: { "screenshot-tools": "expanded" },
              "mods.pageObserver.webmcp": true,
            },
          }),
        ).toString("base64"),
      },
    );
    state = await until(getState, (value) =>
      value.profiles.some(({ id }) => id === peer),
    );
    assert.deepEqual(state.enabled, [personal, work]);
    assert.equal(state.override, work);
    assert.deepEqual(
      state.profiles.find(({ id }) => id === peer).values[privateKey],
      { autoDownload: false },
    );
    await options.getByRole("checkbox", { name: "Enable Work" }).click();
    await until(getState, ({ enabled }) => !enabled.includes(work));
    await until(getRedirects, (results) =>
      results.every((rule) => rule.action.redirect?.url !== base + "/work"),
    );
    await tab.goto(base + "/start");
    assert.equal(tab.url(), base + "/personal");
    await options.reload();
    await options.getByRole("link", { name: "Edit Other browser" }).waitFor();
    assert.equal(
      (await getState()).profiles.find(({ id }) => id === personal).values[
        privateKey
      ].portal.account,
      "private@example.test",
    );
    const exporting = options.waitForEvent("download");
    await personalRow.getByRole("button", { name: "Export" }).click();
    const download = await exporting;
    const file = await download.path();
    assert.ok(file);
    const downloadText = await fs.readFile(file, "utf8");
    assert.equal(downloadText.includes("private@example.test"), false);
    await options.getByLabel("Profile file").setInputFiles(file);
    await options.getByRole("link", { name: "Edit Personal (2)" }).waitFor();
    assert.equal((await getState()).enabled.length, 1);
    await options
      .getByRole("button", { name: "Apply Other browser on this browser" })
      .click();
    await until(getState, ({ override }) => override === peer);
    const popup = await context.newPage();
    await popup.goto(optionsUrl.replace("options.html", "popup.html"));
    await popup
      .locator('[data-popup-item="screenshot-tools"] .mini-screenshot')
      .waitFor();
    await options.goto(optionsUrl + "#Toolbar%20popup");
    await options
      .getByText("Editing")
      .filter({ hasText: "Other browser" })
      .last()
      .waitFor();
    await options
      .getByRole("combobox", { name: "Screenshots presentation" })
      .click();
    await options.getByRole("option", { name: "Compact", exact: true }).click();
    await until(
      getState,
      ({ profiles }) =>
        profiles.find(({ id }) => id === peer).values[popupModes][
          "screenshot-tools"
        ] === "compact",
    );
    await popup
      .locator('[data-popup-item="screenshot-tools"] .mini-screenshot')
      .waitFor({ state: "detached" });
    const peerSnapshot = JSON.parse(
      Buffer.from(
        (await getShared())[peerHeader + ".0"].chunk,
        "base64",
      ).toString("utf8"),
    );
    assert.equal(
      peerSnapshot.values["mods.autoDark.siteStyles.v1"]["mail.google.com"][0]
        .value,
      "link",
    );
    assert.deepEqual(peerSnapshot.values[popupItems], [
      "screenshot-tools",
      "copy-url",
    ]);
    assert.equal(
      peerSnapshot.values[popupModes]["screenshot-tools"],
      "compact",
    );
    await options.goto(optionsUrl + "#Profiles");
    await options
      .getByRole("checkbox", { name: "Enable Other browser" })
      .click();
    await until(getState, ({ enabled }) => !enabled.includes(peer));
    const deliverPeer = async (values, revision) => {
      const chunk = Buffer.from(
        JSON.stringify({ ...peerSnapshot, values }),
      ).toString("base64");
      await options.evaluate(
        ({ peerHeader, revision, chunk }) =>
          chrome.storage.sync.set({
            [peerHeader]: { revision, count: 1 },
            [peerHeader + ".0"]: { revision, chunk },
          }),
        { peerHeader, revision, chunk },
      );
    };
    const beforeBlank = await getSnapshots();
    assert.equal(
      beforeBlank.some(
        ({ profile, reason }) => profile.id === peer && reason === "incoming",
      ),
      false,
    );
    await deliverPeer({}, "fixture-empty-revision");
    await options.reload();
    await options.getByRole("link", { name: "Edit Other browser" }).waitFor();
    assert.deepEqual(
      (await getState()).profiles.find(({ id }) => id === peer).values,
      peerSnapshot.values,
    );
    assert.deepEqual(await getSnapshots(), beforeBlank);
    await deliverPeer(
      { ...peerSnapshot.values, [popupItems]: ["copy-url"] },
      "fixture-new-revision",
    );
    const beforeRecovery = await until(
      getState,
      ({ profiles }) =>
        profiles.find(({ id }) => id === peer).values[popupItems].length === 1,
    );
    const currentSync = await getShared();
    const history = await getSnapshots();
    assert.equal(history[0].reason, "incoming");
    assert.deepEqual(history[0].profile.values, peerSnapshot.values);
    await options
      .getByText("Profile snapshots", { exact: true })
      .press("Enter");
    await options
      .locator("summary")
      .filter({ hasText: /^Other browser$/ })
      .click();
    if (process.env.MODS_PROFILES_SCREENSHOT)
      await options.screenshot({
        path: process.env.MODS_PROFILES_SCREENSHOT.replace(
          /\.png$/,
          "-recovery.png",
        ),
        fullPage: true,
      });
    await options
      .getByRole("button", { name: /Recover a copy of Other browser/ })
      .click();
    await options
      .getByText("Recovered Other browser (recovered) as a disabled profile.")
      .waitFor();
    state = await getState();
    const recovered = state.profiles.find(
      ({ name }) => name === "Other browser (recovered)",
    );
    assert.notEqual(recovered.id, peer);
    assert.equal(recovered.shared, false);
    assert.deepEqual(recovered.values, peerSnapshot.values);
    assert.deepEqual(state.enabled, beforeRecovery.enabled);
    assert.equal(state.override, beforeRecovery.override);
    assert.deepEqual(await getShared(), currentSync);
    await options.evaluate(
      async ({ recoveryKey, dailyAlarm }) => {
        const entries = (await chrome.storage.local.get(recoveryKey))[
          recoveryKey
        ];
        for (const entry of entries)
          if (entry.reason === "daily") entry.time -= 48 * 60 * 60 * 1000;
        await chrome.storage.local.set({ [recoveryKey]: entries });
        await chrome.alarms.create(dailyAlarm, { when: Date.now() });
      },
      { recoveryKey, dailyAlarm },
    );
    const nextDay = await until(getSnapshots, (entries) =>
      entries.some(
        (entry) => entry.reason === "daily" && entry.profile.id === peer,
      ),
    );
    assert.equal(
      nextDay.filter(
        (entry) => entry.reason === "daily" && entry.profile.id === personal,
      ).length,
      2,
    );
    assert.deepEqual(await getShared(), currentSync);
    if (process.env.MODS_PROFILES_SCREENSHOT) {
      await options.setViewportSize({ width: 450, height: 860 });
      await options
        .getByRole("button", { name: /Recover a copy of Other browser/ })
        .first()
        .scrollIntoViewIfNeeded();
      await options.screenshot({
        path: process.env.MODS_PROFILES_SCREENSHOT.replace(
          /\.png$/,
          "-narrow.png",
        ),
      });
    }
    await context.route("https://chatgpt.com/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<title>Active profile fixture</title><form id="composer-background"><textarea id="prompt-textarea"></textarea><button type="button" data-testid="stop-button">Stop</button></form>',
      }),
    );
    const chat = await context.newPage();
    await chat.goto("https://chatgpt.com/c/settings-profile-test");
    await options.goto(
      optionsUrl + `?settingsProfile=${personal}#ChatGPT%20tabs`,
    );
    const indicator = { name: "Show when ChatGPT is responding" };
    await options.getByRole("checkbox", indicator).click();
    await options
      .getByRole("checkbox", { ...indicator, checked: true })
      .waitFor();
    await chat.waitForFunction(
      () => document.title === "◌ Active profile fixture",
    );
    await options.goto(optionsUrl + "#Profiles");
    await options
      .getByRole("checkbox", { name: "Enable Personal", exact: true })
      .click();
    await chat.waitForFunction(
      () => document.title === "Active profile fixture",
    );
    await options.goto(
      optionsUrl +
        `?settingsProfile=${personal}#Page%20rules%7Cscript-explanations`,
    );
    const explanations = options.getByRole("region", {
      name: "AI provider settings",
    });
    const fixtureKey = "fixture-key-only";
    const fixturePassphrase = "fixture passphrase for test";
    await explanations.getByLabel("API key", { exact: true }).fill(fixtureKey);
    await explanations
      .getByRole("checkbox", { name: "Sync this key with a passphrase" })
      .click();
    await explanations.getByLabel("Sync passphrase").fill(fixturePassphrase);
    await explanations.getByRole("button", { name: "Save API key" }).click();
    await explanations
      .getByText("Synced key unlocked for api.openai.com.", { exact: true })
      .waitFor();
    const syncedKeys = await options.evaluate(() =>
      chrome.storage.sync.get(null),
    );
    const keySlot = Object.keys(syncedKeys).find((key) =>
      key.startsWith("mods.scriptExplanationKey."),
    );
    assert.ok(syncedKeys[keySlot].cipher);
    assert.ok(!JSON.stringify(syncedKeys).includes(fixtureKey));
    assert.ok(!JSON.stringify(syncedKeys).includes(fixturePassphrase));
    await options.evaluate(
      (slot) => chrome.storage.session.remove(slot),
      keySlot,
    );
    await options.reload();
    await explanations
      .getByText("Synced key locked for api.openai.com.", { exact: true })
      .waitFor();
    await explanations
      .getByLabel("Sync passphrase")
      .fill("incorrect passphrase");
    await explanations
      .getByRole("button", { name: "Unlock synced key" })
      .click();
    await explanations
      .getByRole("alert")
      .filter({ hasText: "couldn’t unlock" })
      .waitFor();
    await explanations.getByLabel("Sync passphrase").fill(fixturePassphrase);
    await explanations
      .getByRole("button", { name: "Unlock synced key" })
      .click();
    await explanations
      .getByText("Synced key unlocked for api.openai.com.", { exact: true })
      .waitFor();
    await explanations.getByRole("button", { name: "Remove key" }).click();
    await explanations
      .getByText("No key saved for api.openai.com.", { exact: true })
      .waitFor();
    assert.equal((await getShared())[keySlot], undefined);
    console.log(
      "Settings profiles: migration, private settings, Chrome Sync delivery, rule union, override, and feature registration passed",
    );
  } finally {
    await context?.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
