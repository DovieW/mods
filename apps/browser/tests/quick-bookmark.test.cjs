const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { moduleCode } = require("./module-harness.cjs");

const policy = vm.createContext({ URL });
vm.runInContext(
  moduleCode("src/features/quick-bookmark/domain/search.ts"),
  policy,
);
const { collectBookmarks, rankBookmarks, openableBookmark } = policy;
const items = [
  { id: "1", title: "Travel", path: "Projects" },
  { id: "2", title: "Travel", path: "Archive" },
  {
    id: "3",
    title: "Travel Guides",
    path: "Other",
    url: "https://guide.example.test/rules",
  },
  {
    id: "4",
    title: "Field notes",
    path: "Projects",
    url: "https://guide.example.test/birds",
  },
];
const ids = (...args) => Array.from(rankBookmarks(...args), ({ id }) => id);

test("folder ranking combines parent paths, exact titles, usage and recency", () => {
  assert.deepEqual(ids(items, "folders", "projects trav", false, {}), ["1"]);
  assert.deepEqual(
    ids(items, "folders", "", false, {
      1: { count: 2, recent: 30 },
      2: { count: 2, recent: 40 },
    }),
    ["2", "1"],
  );
  assert.deepEqual(ids(items, "folders", "trave", false, {}), ["1", "2"]);
});

test("empty bookmark pickers use the ten most recent distinct save destinations", () => {
  const folders = Array.from({ length: 12 }, (_, index) => ({
    id: `folder-${index}`,
    parentId: "root",
    title: `Folder ${index}`,
    children: [
      {
        id: `bookmark-${index}`,
        parentId: `folder-${index}`,
        title: `Bookmark ${index}`,
        url: `https://example.test/${index}`,
        dateAdded: 10,
      },
    ],
  }));
  folders[11].children.push({
    id: "newest",
    parentId: "folder-11",
    title: "Newest bookmark",
    url: "https://example.test/newest",
    dateAdded: 20,
  });
  const library = collectBookmarks([
    { id: "root", title: "", children: folders },
  ]);
  const usage = Object.fromEntries(
    folders.map(({ id }, index) => [id, { count: 100 - index, recent: index }]),
  );
  usage.deleted = { count: 5, recent: 1000 };
  const recent = Array.from({ length: 10 }, (_, index) => 11 - index);
  assert.deepEqual(
    ids(library, "folders", "", false, usage),
    recent.map((index) => `folder-${index}`),
  );
  assert.deepEqual(ids(library, "bookmarks", "  ", false, usage), [
    "newest",
    ...recent.map((index) => `bookmark-${index}`),
  ]);
  assert.equal(
    ids(library, "bookmarks", "bookmark 0", false, usage)[0],
    "bookmark-0",
  );
  assert.deepEqual(
    ids(items, "bookmarks", "", false, { 1: { count: 1, recent: 50 } }),
    ["4", "3"],
  );
});

test("bookmark URL search is opt-in and bookmarklets are excluded from navigation", () => {
  assert.deepEqual(
    ids(items, "bookmarks", "guide example birds", false, {}),
    [],
  );
  assert.deepEqual(ids(items, "bookmarks", "guide example birds", true, {}), [
    "4",
  ]);
  assert.deepEqual(ids(items, "bookmarks", "travl guides", false, {}), ["3"]);
  assert.equal(openableBookmark("javascript:alert(1)"), false);
  assert.equal(openableBookmark("https://user:pass@example.test"), false);
  assert.equal(openableBookmark("https://example.test"), true);
});

test("row actions use the live bookmark, validate its type and recheck the source before copying", async () => {
  const sandbox = vm.createContext({ URL });
  vm.runInContext(
    moduleCode("src/features/quick-bookmark/adapters/worker.ts"),
    sandbox,
  );
  const source = {
    id: 11,
    windowId: 3,
    url: "https://source.example/",
    active: true,
    incognito: false,
    groupId: -1,
  };
  const nodes = {
    root: { id: "root", title: "" },
    bar: { id: "bar", title: "Bookmarks bar", parentId: "root" },
    folder: { id: "folder", title: "Birds", parentId: "bar" },
    link: {
      id: "link",
      title: "Travel",
      parentId: "folder",
      url: "https://guide.example/birds",
    },
  };
  const copied = [],
    opened = [];
  let navigated = false;
  const api = {
    permissions: { contains: async () => true },
    tabs: {
      get: async () => ({ ...source, active: !navigated }),
      create: async ({ url }) => {
        opened.push(url);
        return {};
      },
    },
    bookmarks: { get: async (id) => [nodes[id]] },
  };
  const run = (bookmarkId, placement) =>
    sandbox.performBookmark(
      api,
      { source, bookmarkId, placement },
      {},
      3,
      async (value) => copied.push(value),
    );
  await run("folder", "manager");
  await run("link", "manager");
  assert.deepEqual(opened, [
    "chrome://bookmarks/?id=folder",
    "chrome://bookmarks/?id=folder",
  ]);
  await run("folder", "copy-path");
  await run("link", "copy-url");
  nodes.link.url = "https://live.example/renamed";
  await run("link", "copy-domain");
  await assert.rejects(run("folder", "copy-url"));
  await assert.rejects(run("link", "copy-path"));
  await assert.rejects(run("deleted", "copy-url"));
  api.bookmarks.get = async (id) => {
    navigated = true;
    return [nodes[id]];
  };
  await assert.rejects(run("link", "copy-url"));
  assert.deepEqual(copied, [
    "Bookmarks bar / Birds",
    "https://guide.example/birds",
    "live.example",
  ]);
});
