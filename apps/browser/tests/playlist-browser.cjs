const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const playlistUrl = "https://www.youtube.com/playlist?list=PL-fixture";
const watchUrl = "https://www.youtube.com/watch?v=one&list=PL-fixture";
function video(duration, id = "one", list = "PL-fixture") {
  return `<yt-lockup-view-model><a href="/watch?v=${id}&amp;list=${list}">
    <yt-thumbnail-badge-view-model>${duration}</yt-thumbnail-badge-view-model>
  </a></yt-lockup-view-model>`;
}

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mods-playlist-"));
  const extension = path.join(profile, "extension");
  await fs.cp(
    process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
    extension,
    {
      recursive: true,
    },
  );
  const manifestFile = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  // The extension page is opened directly in this fixture. A real toolbar
  // invocation supplies activeTab access in the shipped manifest.
  manifest.host_permissions = [
    "https://www.youtube.com/*",
    "https://www.googleapis.com/*",
  ];
  manifest.permissions.push("identity");
  manifest.optional_permissions = manifest.optional_permissions.filter(
    (item) => item !== "identity",
  );
  manifest.oauth2 = {
    client_id: "1-test.apps.googleusercontent.com",
    scopes: ["https://www.googleapis.com/auth/youtube.readonly"],
  };
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;
    await context.route("https://www.youtube.com/**", async (route) => {
      const url = route.request().url();
      if (url === watchUrl) {
        await route.fulfill({
          contentType: "text/html",
          body: `<ytd-playlist-panel-renderer>
          <span class="index-message">1 / 2</span>
          <ytd-playlist-panel-video-renderer><a href="${watchUrl}">Video</a>
          <ytd-thumbnail-overlay-time-status-renderer><span id="text">2:59</span></ytd-thumbnail-overlay-time-status-renderer>
          </ytd-playlist-panel-video-renderer></ytd-playlist-panel-renderer>`,
        });
      } else if (url === playlistUrl) {
        await route.fulfill({
          contentType: "text/html",
          body: `<title>Fixture playlist</title>
          <ytd-browse><yt-page-header-view-model><yt-content-metadata-view-model>Playlist • 3 videos • 42 views</yt-content-metadata-view-model></yt-page-header-view-model><main id="primary"><yt-item-section-renderer id="rows">
          ${video("2:59")}${video("1:03:04")}${video("44:00", "unrelated", "PL-other")}
          </yt-item-section-renderer><div style="height:1800px"></div>
          <yt-continuation-item-view-model id="next" style="display:block;height:50px"></yt-continuation-item-view-model>
          </main></ytd-browse><script>
            const next = document.querySelector('#next');
            const loading = new IntersectionObserver(([entry]) => {
              if (!entry.isIntersecting) return;
              loading.disconnect();
              document.querySelector('#rows').insertAdjacentHTML('beforeend', ${JSON.stringify(video("0:57", "two"))});
              // YouTube can retain the marker after its last batch.
            });
            loading.observe(next);
          </script>`,
        });
      } else if (url.includes("PL-missing")) {
        await route.fulfill({
          contentType: "text/html",
          body: `<ytd-browse><main id="primary">
          <ytd-playlist-video-renderer><a href="/watch?v=one&amp;list=PL-missing">Video</a><ytd-thumbnail-overlay-time-status-renderer>2:59</ytd-thumbnail-overlay-time-status-renderer></ytd-playlist-video-renderer>
          <ytd-playlist-video-renderer>Private video</ytd-playlist-video-renderer>
          </main></ytd-browse>`,
        });
      } else
        await route.fulfill({ contentType: "text/html", body: "No playlist" });
    });
    await worker.evaluate(() =>
      chrome.storage.sync.set({
        "mods.ui.v1.popupItems": ["playlist-duration"],
      }),
    );
    const page = await context.newPage();
    const popup = await context.newPage();
    await popup.addInitScript(() => {
      if (location.protocol !== "chrome-extension:") return;
      let connected = false;
      chrome.identity.getAuthToken = async ({ interactive, scopes }) => {
        if (
          scopes?.length !== 1 ||
          scopes[0] !== "https://www.googleapis.com/auth/youtube.readonly"
        )
          throw Error("Playlist totals must request read-only access.");
        connected ||= interactive;
        return connected ? { token: "playlist-fixture" } : {};
      };
    });
    async function show(url) {
      await page.goto(url);
      await page.bringToFront();
      await popup.goto(`chrome-extension://${id}/popup.html`);
      await popup.getByRole("main", { name: "Toolbar popup items" }).waitFor();
    }
    await show(playlistUrl);
    const card = popup.getByRole("region", {
      name: "YouTube playlist duration",
    });
    await card.getByText("1h 6m 3s", { exact: true }).waitFor();
    assert.match(await card.innerText(), /Subtotal · 2 videos/);
    await card
      .getByRole("button", { name: "Load more and recalculate" })
      .click();
    await card.getByText("1h 7m 0s", { exact: true }).waitFor();
    assert.match(await card.innerText(), /Total · 3 videos/);
    assert.equal(await page.evaluate(() => scrollY), 0, "restore page scroll");
    assert.equal(
      await page.getByText("Playlist duration", { exact: true }).count(),
      0,
    );
    await show(watchUrl);
    await card.getByText("2m 59s", { exact: true }).waitFor();
    assert.match(await card.innerText(), /Subtotal · 1 video/);
    const playlistTab = context.waitForEvent("page");
    await card.getByRole("button", { name: "Open playlist page" }).click();
    const opened = await playlistTab;
    await opened.waitForURL(playlistUrl);
    await opened.close();
    await show("https://www.youtube.com/playlist?list=PL-missing");
    await card.getByText("2m 59s", { exact: true }).waitFor();
    assert.match(
      await card.innerText(),
      /1 loaded entry has no readable duration/,
    );
    assert.match(await card.innerText(), /Subtotal/);
    const apiRequests = [];
    await context.route(
      "https://www.googleapis.com/youtube/v3/**",
      async (route) => {
        const request = new URL(route.request().url());
        apiRequests.push(request);
        if (request.pathname.endsWith("/playlistItems")) {
          const item = { contentDetails: { videoId: "one" } };
          await route.fulfill({
            json: request.searchParams.has("pageToken")
              ? { items: [item, {}] }
              : { items: Array(50).fill(item), nextPageToken: "p2" },
          });
        } else {
          await route.fulfill({
            json: {
              items: [{ id: "one", contentDetails: { duration: "PT1M" } }],
            },
          });
        }
      },
    );
    await card.getByRole("button", { name: "Connect YouTube" }).click();
    await card.getByText("51m 0s", { exact: true }).waitFor();
    assert.match(await card.innerText(), /Subtotal · 51 videos/);
    assert.match(await card.innerText(), /1 entry has no readable duration/);
    assert.equal(apiRequests.length, 3);
    assert.equal(apiRequests[2].searchParams.get("id"), "one");
    await show("https://www.youtube.com/watch?v=standalone");
    await popup.getByRole("button", { name: "Customize popup" }).waitFor();
    assert.equal(await card.count(), 0);
    console.log(
      "PASS playlist totals, duplicate entries, lazy loading, scroll restoration, watch sidebar, missing durations and read-only API pagination",
    );
  } finally {
    await context.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
