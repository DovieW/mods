const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");

function load(module, globals = {}) {
  const policy = vm.createContext({ URL, URLSearchParams, ...globals });
  vm.runInContext(moduleCode(module), policy);
  return policy;
}

test("running a URL rule keeps open tabs in their browsing mode and rechecks queued access", async () => {
  const id = "c6f9269c-3325-43e3-b9b7-3655a2731a76";
  const source =
    "https://example.test/clean?keep=1&utm_source=chatgpt.com#part";
  const destination = "https://example.test/clean?keep=1#part";
  const rule = {
    id,
    enabled: true,
    kind: "strip",
    scope: "domain",
    source: "example.test",
    subdomains: true,
    exceptions: ["exclude.example.test"],
    query: "names",
    names: ["utm_source"],
    keep: [],
  };
  let granted = true;
  const permissions = {
    async contains({ origins }) {
      assert.equal(origins[0], "*://*.example.test/*");
      return granted;
    },
  };
  const { runOnOpenTabs, allowUrlRuleNavigation } = load(
    "src/features/url-rules/adapters/open-tabs.ts",
    {
      chrome: {
        permissions,
        storage: {
          local: { get: async () => ({ "mods.urlRules.v1": [rule] }) },
        },
      },
    },
  );
  const tab = { url: source, status: "complete", incognito: false };
  const navigated = [];
  let queries = 0;
  const api = {
    permissions,
    tabs: {
      async query(query) {
        queries++;
        assert.equal(query.windowType, "normal");
        assert.equal(query.status, "complete");
        return [
          { ...tab, id: 1 },
          { ...tab, id: 2, incognito: true },
          { ...tab, id: 3, discarded: true },
          { ...tab, id: 4, frozen: true },
          { ...tab, id: 5, pendingUrl: "https://different.example.test/" },
          { ...tab, id: 6, mutedInfo: { reason: "capture" } },
          {
            ...tab,
            id: 7,
            url: source.replace("example.", "exclude.example."),
          },
          { ...tab, id: 8, url: destination },
        ];
      },
    },
  };
  const loads = {
    async navigate(current, navigation) {
      navigated.push(current.id);
      assert.equal(navigation.ruleId, id);
      assert.equal(navigation.destination, destination);
      return "queued";
    },
  };
  const result = await runOnOpenTabs(api, loads, id, false);
  assert.equal(result.queued, 1);
  assert.deepEqual(navigated, [1]);
  assert.equal(queries, 1);
  assert.equal(
    await allowUrlRuleNavigation(source, { ruleId: id, destination }),
    true,
  );
  granted = false;
  assert.equal(
    await allowUrlRuleNavigation(source, { ruleId: id, destination }),
    false,
  );
  await assert.rejects(
    runOnOpenTabs(api, loads, id, false),
    /Allow site access/,
  );
  assert.equal(queries, 1);
});

test("host permission scopes distinguish schemes, subdomains and combined grants", () => {
  const { hostPermissionCovered, hostPermissionsOverlap } = load(
    "src/core/rules/host-permissions.ts",
  );
  assert(
    hostPermissionsOverlap("https://*.example.test/*", "*://example.test/*"),
  );
  assert(
    !hostPermissionsOverlap(
      "https://*.example.test/*",
      "https://badexample.test/*",
    ),
  );
  assert(!hostPermissionsOverlap("https://*/*", "http://*.example.test/*"));
  assert(
    hostPermissionCovered(
      ["http://example.test/*", "https://*.example.test/*"],
      "*://example.test/*",
    ),
  );
  assert(
    !hostPermissionCovered(["*://example.test/*"], "https://*.example.test/*"),
  );
  assert(!hostPermissionCovered(["https://*/*"], "*://example.test/*"));
});

test("optional page lifecycle filters static origins and keeps saves ordered after failures", async () => {
  const listeners = new Map();
  const event = (name) => ({
    addListener: (listener) => listeners.set(name, listener),
  });
  const { registerOptionalPageLifecycle } = load(
    "src/platform/chrome/optional-page-lifecycle.ts",
    {
      chrome: {
        runtime: { onStartup: event("startup"), onInstalled: event("install") },
        permissions: { onAdded: event("add"), onRemoved: event("remove") },
      },
    },
  );
  const seen = [];
  const queue = registerOptionalPageLifecycle({
    origins: ["https://example.test/*"],
    async reconcile(change) {
      seen.push(change.kind);
    },
    onError() {
      assert.fail("Lifecycle reconciliation unexpectedly failed");
    },
  });
  const start = Promise.withResolvers();
  const first = queue(async () => {
    seen.push("first save");
    await start.promise;
    throw Error("Chrome rejected registration");
  });
  listeners.get("install")({ reason: "install" });
  listeners.get("add")({ origins: ["https://another.test/*"] });
  listeners.get("remove")({ origins: ["http://*/*"] });
  listeners.get("remove")({ origins: ["https://*.example.test/*"] });
  const second = queue(async () => seen.push("second save"));
  start.resolve();
  await assert.rejects(first, /rejected registration/);
  await second;
  listeners.get("add")({ origins: ["<all_urls>"] });
  listeners.get("startup")();
  await queue(async () => {});
  assert.deepEqual(seen, [
    "first save",
    "permission",
    "second save",
    "permission",
    "startup",
  ]);
});

test("selection highlighting restores saved behavior when Chrome rejects registration", async () => {
  const storage = {};
  const listeners = new Map();
  const event = (name) => ({
    addListener: (listener) => listeners.set(name, listener),
  });
  const settings = {
    enabled: true,
    allSites: false,
    caseSensitive: false,
    wholeWord: false,
    hosts: ["example.test"],
    excluded: [],
  };
  const key = "mods.selectionHighlight.v1";
  const grantKey = "mods.selectionHighlight.grants.v1";
  let fail = true;
  let script;
  const { registerSelectionHighlight } = load(
    "src/features/selection-highlight/adapters/worker.ts",
    {
      console,
      chrome: {
        runtime: {
          id: "fixture",
          getURL: (page) => "chrome-extension://fixture/" + page,
          onStartup: event("startup"),
          onInstalled: event("install"),
          onMessage: event("message"),
        },
        permissions: {
          onAdded: event("add"),
          onRemoved: event("remove"),
          contains: async () => true,
        },
        storage: {
          local: {
            onChanged: event("storage"),
            get: async () => ({ ...storage }),
            set: async (next) => Object.assign(storage, next),
          },
        },
        scripting: {
          getRegisteredContentScripts: async () => (script ? [script] : []),
          registerContentScripts: async ([next]) => {
            if (fail) throw Error("Chrome rejected the registration");
            script = next;
          },
          unregisterContentScripts: async () => {
            script = undefined;
          },
          updateContentScripts: async () => {
            assert.fail("No-op saves should not update the registration");
          },
        },
      },
    },
  );
  registerSelectionHighlight();
  const save = () =>
    new Promise((resolve) => {
      const handler = listeners.get("message");
      const message = { type: "mods.selectionHighlight.save", settings };
      const sender = {
        id: "fixture",
        frameId: 0,
        url: "chrome-extension://fixture/options.html",
      };
      assert.equal(
        handler(message, { ...sender, frameId: 2 }, () =>
          assert.fail("Unauthorized response"),
        ),
        false,
      );
      assert.equal(handler(message, sender, resolve), true);
    });
  assert.equal(
    (await save()).error,
    "Chrome could not apply selection highlighting.",
  );
  assert.equal(storage[key].enabled, false);
  assert.equal(script, undefined);
  fail = false;
  assert.equal((await save()).ok, true);
  assert.equal((await save()).ok, true);
  assert.equal(storage[key].enabled, true);
  assert.equal(storage[grantKey][0], "*://example.test/*");
  assert.equal(script.allFrames, true);
});

test("editing a redirect preserves the winning position in the preview", () => {
  const { putNavigationRule, previewNavigation } = load(
    "src/features/url-rules/domain/rules.ts",
  );
  const source = "https://example.test/start";
  const first = {
    id: "first",
    kind: "redirect",
    scope: "exact",
    source,
    enabled: true,
    subdomains: false,
    exceptions: [],
    destination: "https://example.test/a",
  };
  const second = {
    ...first,
    id: "second",
    destination: "https://example.test/b",
  };
  const rules = [first, second];
  const edited = { ...first, destination: "https://example.test/c" };
  assert.equal(
    previewNavigation(putNavigationRule(rules, edited, first.id), source).href,
    edited.destination,
  );
  assert.equal(previewNavigation(rules, source).href, first.destination);
});

test("restore exemptions use saved URL scopes without site or navigation effects", async () => {
  const key = "mods.urlRules.v1";
  const base = {
    kind: "loadOnRestore",
    enabled: true,
    subdomains: false,
    exceptions: [],
  };
  const rules = [
    { scope: "exact", source: "https://example.test/path?keep=1" },
    { scope: "prefix", source: "https://example.test/docs/" },
    {
      scope: "domain",
      source: "resume.test",
      subdomains: true,
      exceptions: ["exclude.resume.test"],
    },
    { scope: "domain", source: "disabled.test", enabled: false },
    { scope: "domain", source: "activates.test", onActivate: true },
    { scope: "domain", source: "links.test", linksOnly: true },
    { scope: "any", source: "" },
  ].map((rule, index) => ({
    ...base,
    ...rule,
    id: `c6f9269c-3325-43e3-b9b7-3655a2731a7${index}`,
  }));
  const {
    loadRestoreExemptions,
    loadUrlRules,
    urlRuleSiteRequirements,
    allowedPatterns,
  } = load("src/features/url-rules/adapters/storage.ts", {
    chrome: {
      storage: { local: { get: async () => ({ [key]: rules }) } },
      permissions: { contains: () => assert.fail("Unneeded site grant") },
    },
  });
  const matches = await loadRestoreExemptions();
  for (const address of [
    "https://example.test/path?keep=1#part",
    "https://example.test/docs/reference",
    "https://sub.resume.test/",
  ])
    assert.equal(matches(new URL(address)), true, address);
  for (const address of [
    "https://example.test/path?keep=2",
    "https://example.test/docstring",
    "https://nested.exclude.resume.test/",
    "https://notresume.test/",
    "https://disabled.test/",
    "https://activates.test/",
    "https://links.test/",
    "ftp://resume.test/",
  ])
    assert.equal(matches(new URL(address)), false, address);

  const saved = await loadUrlRules();
  assert.equal(saved.length, 4);
  assert.equal((await urlRuleSiteRequirements()).length, 0);
  assert.equal((await allowedPatterns(saved)).size, 0);
  const { compileNavigationRule, nextNavigationStep } = load(
    "src/features/url-rules/domain/rules.ts",
  );
  assert.equal(nextNavigationStep(saved, new URL(rules[0].source)), undefined);
  for (const rule of saved)
    assert.equal(compileNavigationRule(rule, 1, 1).length, 0);
});

test("the link preview preserves Chrome's behavior for same-document anchors", async () => {
  const { previewLinkRules } = load(
    "src/features/link-rules/adapters/options.ts",
  );
  const source = new URL("https://example.test/guide");
  const anchor = new URL("#index", source);
  assert.equal(
    (await previewLinkRules(source, anchor, "link")).sameDocument,
    true,
  );
  const newTab = await previewLinkRules(source, anchor, "new-tab");
  assert.equal(
    newTab.behavior,
    "Open a new tab using Chrome’s normal behavior",
  );
  assert.equal(newTab.sameDocument, undefined);
});

test("Page scripts verifies the original page across the Options handoff", async () => {
  const original = {
    id: 7,
    windowId: 1,
    incognito: false,
    url: "https://example.test/start",
  };
  let source = original;
  let opened;
  const session = {};
  const globals = {
    crypto: require("node:crypto").webcrypto,
    chrome: {
      runtime: { getURL: (page) => `chrome-extension://fixture/${page}` },
      tabs: {
        query: async () => [source],
        get: async () => source,
        getCurrent: async () => ({ windowId: 1, incognito: false }),
        create: async (options) => {
          opened = new URL(options.url);
        },
      },
      storage: {
        session: {
          get: async () => session,
          set: async (record) => Object.assign(session, record),
        },
      },
    },
  };
  const { workspaceBrowser } = load(
    "src/features/workspace/adapters/browser.ts",
    globals,
  );
  const { openPageScripts } = load(
    "src/platform/chrome/page-scripts.ts",
    globals,
  );
  const port = workspaceBrowser();
  await openPageScripts(globals.chrome, original, original);
  const token = opened.searchParams.get("pageSource");
  assert(token);
  assert(!opened.href.includes("example.test"));
  source = { ...original, url: "https://example.test/later" };
  assert.equal(await port.sourceTab(source.id, token), undefined);
  source = { ...original, windowId: 2 };
  assert.equal(await port.sourceTab(source.id, token), undefined);
  source = { ...original, pendingUrl: "https://example.test/loading" };
  assert.equal(await port.sourceTab(source.id, token), undefined);
  assert.equal((await port.sourceTab(source.id)).url, original.url);
  source = original;
  assert.equal((await port.sourceTab(source.id, token)).url, original.url);
  source = undefined;
  assert.equal(await port.sourceTab(original.id, token), undefined);
});

test("interrupted Page rules changes recover from saved rules on worker wake", async () => {
  const own = 32001;
  const foreign = { id: 31001 };
  const values = {};
  const pending = "mods.pageRules.pending.v1";
  let network = [foreign];
  let handler;
  let interrupt;
  let recovered;
  const ignoredEvent = { addListener() {} };
  function startWorker() {
    const { registerPageRules } = load(
      "src/features/page-rules/adapters/worker.ts",
      {
        console,
        crypto: require("node:crypto").webcrypto,
        chrome: {
          runtime: {
            id: "fixture",
            getURL: (page) => `chrome-extension://fixture/${page}`,
            onStartup: ignoredEvent,
            onInstalled: ignoredEvent,
            onMessage: {
              addListener(listener) {
                handler = listener;
              },
            },
          },
          permissions: {
            contains: async () => true,
            onAdded: ignoredEvent,
            onRemoved: ignoredEvent,
          },
          scripting: { getRegisteredContentScripts: async () => [] },
          declarativeNetRequest: {
            getDynamicRules: async () => network,
            updateDynamicRules: async ({ removeRuleIds, addRules }) => {
              network = [
                ...network.filter(({ id }) => !removeRuleIds.includes(id)),
                ...addRules,
              ];
            },
          },
          storage: {
            local: {
              onChanged: ignoredEvent,
              get: async () => values,
              set: async (changes) => {
                if (changes[pending] === false && interrupt) {
                  interrupt.resolve();
                  return new Promise(() => {});
                }
                Object.assign(values, changes);
                if (changes[pending] === false) recovered?.resolve();
              },
            },
          },
        },
      },
    );
    registerPageRules();
  }
  const sender = {
    id: "fixture",
    frameId: 0,
    url: "chrome-extension://fixture/options.html",
  };
  const save = {
    operation: "save",
    id: null,
    rule: {
      name: "Block fixture",
      action: "block-site",
      enabled: true,
      scope: "domain",
      source: "example.test",
      subdomains: false,
      exceptions: [],
      detail: "",
    },
  };
  const change = (message) =>
    new Promise((resolve) => {
      assert.equal(
        handler({ type: "mods.pageRules.change", ...message }, sender, resolve),
        true,
      );
    });
  async function restart() {
    interrupt = undefined;
    recovered = Promise.withResolvers();
    startWorker();
    await recovered.promise;
    assert.equal(values[pending], false);
  }
  startWorker();
  interrupt = Promise.withResolvers();
  void change(save);
  await interrupt.promise;
  assert(network.some(({ id }) => id === own));
  assert.equal(values[pending], true);
  await restart();
  assert.deepEqual(network, [foreign]);
  assert.equal(values["mods.pageRules.v1"].length, 0);
  assert.equal((await change(save)).ok, true);
  const [rule] = values["mods.pageRules.v1"];
  interrupt = Promise.withResolvers();
  void change({ operation: "remove", id: rule.id });
  await interrupt.promise;
  assert.deepEqual(network, [foreign]);
  await restart();
  assert.equal(values["mods.pageRules.v1"][0].id, rule.id);
  assert(network.some(({ id }) => id === own));
});

test("shared rule matching preserves legacy URL prefixes and distinguishes path segments", () => {
  const { matchesScope, scopeRegex, normalizeScope } = load(
    "src/core/rules/scope.ts",
  );
  const original = {
    scope: "prefix",
    source: "https://example.com:4040/news",
    subdomains: false,
    exceptions: [],
  };
  const next = normalizeScope({ ...original, scope: "path" });
  for (const [address, expected] of [
    ["https://example.com:4040/news", true],
    ["https://example.com:4040/news?id=3#section", true],
    ["https://example.com:4040/news/story", true],
    ["https://example.com:4040/newsletter", false],
    ["https://example.com/news", false],
    ["http://example.com:4040/news", false],
  ]) {
    assert.equal(matchesScope(next, new URL(address)), expected);
    assert.equal(
      new RegExp(scopeRegex(next)).test(address.split("#")[0]),
      expected,
    );
  }
  assert(
    matchesScope(original, new URL("https://example.com:4040/newsletter")),
  );
  const domain = normalizeScope({
    ...original,
    source: "example.com",
    scope: "domain",
    subdomains: true,
    exceptions: ["news.example.com"],
  });
  assert(!matchesScope(domain, new URL("https://a.news.example.com/")));
  assert(matchesScope(domain, new URL("https://docs.example.com/")));
});

test("playback gate honors the cutoff and allows intentional continuation", () => {
  const { createPlaybackGate, policy } = load(
    "src/features/youtube-autoplay/domain/gate.ts",
  );
  assert.deepEqual({ ...policy(undefined) }, { all: false, seconds: 3 });
  assert.deepEqual(
    { ...policy({ all: true, seconds: -1 }) },
    {
      all: true,
      seconds: 3,
    },
  );
  assert(!createPlaybackGate(0, true, 0).select(0));
  assert(createPlaybackGate(100, true, 5000).select(5100));
  assert(!createPlaybackGate(100, true, 5000).select(5101));
  const early = createPlaybackGate(0, true);
  assert(!early.shouldPlay());
  assert(early.select(3000));
  early.startedPlaying();
  assert(early.continuesInBackground());
  const late = createPlaybackGate(0, true);
  assert(!late.select(3001));
  late.deliberatePlay();
  assert(late.shouldPlay());
  assert(createPlaybackGate(0, false).shouldPlay());
});

function desktopFixture() {
  const titleHash = (value) =>
    [...("fixture" + value)].reduce(
      (hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619),
      2166136261,
    ) >>> 0;
  const bounds = { left: 0, top: 0, width: 1000, height: 700 };
  const source = {
    title: titleHash("Current"),
    source: true,
    destination: false,
    ...bounds,
  };
  const target = {
    title: titleHash("Reading"),
    source: false,
    destination: true,
    ...bounds,
  };
  const windows = [
    { id: 1, title: "Current", ...bounds },
    { id: 2, title: "Reading", ...bounds },
  ];
  const snapshot = { ok: true, salt: "fixture", windows: [source, target] };
  return { windows, snapshot };
}

test("desktop lookup checks the focused source and rejects duplicate destinations", () => {
  const { destinationId } = load(
    "src/features/virtual-desktop/domain/destination.ts",
  );
  const { windows, snapshot } = desktopFixture();
  assert.equal(destinationId(snapshot, windows, 1).id, 2);
  assert.equal(
    destinationId(
      snapshot,
      [
        { ...windows[0], title: "Updated", focused: true },
        { ...windows[1], focused: false },
      ],
      1,
    ).id,
    2,
  );
  assert.equal(destinationId(snapshot, windows, 2).error, "desktop_source");
  assert.equal(
    destinationId(snapshot, [...windows, { ...windows[1], id: 3 }], 1).error,
    "desktop_destination",
  );
});

test("only a successful rightward move follows the tab into the destination window", async () => {
  const { moveTabToDesktop } = load(
    "src/features/virtual-desktop/adapters/worker.ts",
  );
  const { windows, snapshot } = desktopFixture();
  const tabs = windows.map(({ id, title }) => ({
    id: 10 + id,
    windowId: id,
    title,
    active: true,
  }));
  const context = { active: tabs[0], window: windows[0] };
  const calls = [];
  const api = {
    permissions: { contains: async () => true },
    runtime: { sendNativeMessage: async () => snapshot },
    windows: {
      getAll: async () => windows,
      get: async (id) => ({
        ...windows.find((w) => w.id === id),
        type: "normal",
      }),
      update: async (id, props) => calls.push(["focus", id, props.focused]),
    },
    tabs: {
      query: async ({ windowId }) =>
        tabs.filter((t) => !windowId || windowId === t.windowId),
      get: async () => tabs[0],
      move: async (id, props) => calls.push(["move", id, props.windowId]),
      update: async (id, props) => {
        calls.push(["select", id, props.active]);
        return { id, windowId: 2, active: true };
      },
    },
  };
  await moveTabToDesktop(api, context, "right");
  assert.deepEqual(calls.splice(0), [
    ["move", 11, 2],
    ["select", 11, true],
    ["focus", 2, true],
  ]);
  await moveTabToDesktop(api, context, "left");
  assert.deepEqual(calls.splice(0), [["move", 11, 2]]);
  api.tabs.update = async () => ({ windowId: 3, active: true });
  await assert.rejects(moveTabToDesktop(api, context, "right"), {
    code: "desktop_focus",
  });
  assert.deepEqual(calls.splice(0), [["move", 11, 2]]);
  api.tabs.move = async () => {
    throw Error("Move failed");
  };
  await assert.rejects(moveTabToDesktop(api, context, "right"), /Move failed/);
  assert.deepEqual(calls, []);
});

test("All tabs can reacquire navigated pages without retargeting stale reads or approvals", async () => {
  const tab = { id: 5, windowId: 1, url: "https://example.org/one" };
  const { createScope } = load("src/features/assistant/adapters/scope.ts", {
    chrome: { tabs: { get: async () => tab, query: async () => [tab] } },
  });
  const signal = new AbortController().signal;
  const scope = createScope("all", tab, signal);
  const single = createScope("tab", tab, signal);
  tab.url = "https://example.org/two";
  await assert.rejects(scope.resolve("current", true), /browser_list_tabs/);
  const next = scope.remember((await scope.list())[0]);
  assert.equal((await scope.resolve(next, true)).url, tab.url);
  await assert.rejects(single.list(), /new turn/);
  tab.url = "https://example.org/one";
  await assert.rejects(
    createScope("all", tab, signal, scope.snapshot()).resolve("current"),
    /reference changed/,
  );
});
test("side panel toggle calls open before the command gesture expires", async () => {
  for (const visible of [true, false]) {
    const { toggleModsSidebar } = load("src/platform/chrome/side-panel.ts");
    const calls = [];
    const run = toggleModsSidebar(
      {
        runtime: { sendMessage: async () => visible },
        sidePanel: {
          open: async () => calls.push("open"),
          close: async () => calls.push("close"),
        },
      },
      { windowId: 1 },
    );
    assert.deepEqual(calls, ["open"]);
    await run;
    assert.deepEqual(calls, visible ? ["open", "close"] : ["open"]);
  }
});
