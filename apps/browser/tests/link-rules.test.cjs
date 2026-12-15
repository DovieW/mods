const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");
const policy = vm.createContext({ URL });
vm.runInContext(moduleCode("src/features/link-rules/domain/rules.ts"), policy);
const {
  allWebsites,
  gmailProtectedDestination,
  normalizeDraft,
  sourcePattern,
  rulesForPage,
  selectRule,
  webUrl,
} = policy;

const defaults = {
  destination: "example.com",
  subdomains: false,
  source: "",
  mode: "foreground",
};

test("only Gmail's own mail origin interprets the Google safety link for matching", () => {
  const inbox = new URL("https://mail.google.com/mail/u/0/#inbox");
  const wrapper = new URL(
    "https://www.google.com/url?q=https%3A%2F%2Ftracking.example.com%2Fgo",
  );
  assert.equal(
    gmailProtectedDestination(inbox, wrapper)?.hostname,
    "tracking.example.com",
  );
  assert.equal(
    gmailProtectedDestination(new URL("https://mail.example.com/"), wrapper),
    undefined,
  );
  const unrelated = new URL(wrapper);
  unrelated.hostname = "www.google.com.example.com";
  assert.equal(gmailProtectedDestination(inbox, unrelated), undefined);
  wrapper.searchParams.append("q", "https://unrelated.example/");
  assert.equal(gmailProtectedDestination(inbox, wrapper), undefined);
});

test("link rules sanitize hosts and request access to the source only", () => {
  const draft = normalizeDraft({
    ...defaults,
    destination: " BÜCHER.de ",
    source: "https://github.com:443/notifications",
  });
  assert.equal(draft.destination, "xn--bcher-kva.de");
  assert.equal(draft.source, "https://github.com:443/notifications");
  assert.equal(draft.placement, "near");
  assert.equal(draft.pin, "unpinned");
  assert.equal(draft.group, "chrome");
  assert.equal(sourcePattern(draft), "https://github.com/*");
  assert.equal(sourcePattern(defaults), allWebsites);
  for (const bad of [
    { destination: "https://example.com" },
    { destination: "*.example.com" },
    { destination: "user@example.com" },
    { source: "file:///tmp" },
    { source: "chrome://settings" },
    { source: "ftp://example.com/path" },
    { source: "https://example.com/?account=example" },
    { placement: "unknown" },
    { pin: true },
    { group: 12 },
  ])
    assert.equal(normalizeDraft({ ...defaults, ...bad }), undefined);
  for (const bad of [
    "javascript:void(0)",
    "mailto:user@example.com",
    "https://name:secret@example.com",
  ]) {
    assert.equal(webUrl(bad), undefined);
  }
});

test("specific sources and longest matching paths win with scoped access", () => {
  const global = { ...defaults, id: "global", subdomains: true };
  const site = {
    ...defaults,
    id: "site",
    source: "*://github.com/",
    mode: "current",
  };
  const prefix = {
    ...site,
    id: "prefix",
    source: "*://github.com/notifications",
    mode: "background",
  };
  const rules = [global, site, prefix];
  const both = new Set([allWebsites, "*://github.com/*"]);
  const narrow = new Set(["*://github.com/*"]);
  const route = (source, target, grants) =>
    selectRule(
      rulesForPage(rules, grants, new URL(source)),
      new URL(source),
      new URL(target),
    )?.id;
  assert.equal(
    route(
      "https://github.com/notifications/unread",
      "https://example.com/",
      both,
    ),
    "prefix",
  );
  assert.equal(
    route("https://github.com/explore", "https://example.com/", both),
    "site",
  );
  assert.equal(
    route("https://github.com/explore", "https://sub.example.com/", both),
    "global",
  );
  assert.equal(
    route("https://github.com/explore", "https://notexample.com/", both),
    undefined,
  );
  assert.equal(
    route("https://github.com/explore", "https://sub.example.com/", narrow),
    undefined,
  );
  assert.equal(
    route("https://other.example/explore", "https://example.com/", narrow),
    undefined,
  );
});
