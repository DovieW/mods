const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { start, prepare } = require("./assistant-workspace-fixture.cjs");
const wheels = process.env.MODS_TEST_PYTHON_WHEELS;
const live = process.env.MODS_TEST_PYTHON_INSTALL === "1";
const optional = Boolean(wheels) || live;

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-python-"));
  let device, second;
  try {
    await prepare(root);
    const extension = path.join(root, "extension");
    const manifest = JSON.parse(
      await fs.readFile(path.join(extension, "manifest.json"), "utf8"),
    );
    assert.deepEqual(manifest.sandbox.pages, ["python-frame.html"]);
    assert.match(
      manifest.content_security_policy.sandbox,
      /connect-src 'none'/,
    );
    assert.doesNotMatch(
      manifest.content_security_policy.sandbox,
      /allow-same-origin|'unsafe-eval'/,
    );
    assert.doesNotMatch(
      JSON.stringify(manifest.web_accessible_resources),
      /python/,
    );
    let broken = false;
    const downloads = [];
    async function installer({ browser, panel }) {
      await browser.route(
        "https://cdn.jsdelivr.net/pyodide/**",
        async (route) => {
          const req = route.request();
          assert(!req.headers().cookie && !req.headers().referer);
          const name = new URL(req.url()).pathname.split("/").pop();
          downloads.push(name);
          const wheel = name.endsWith(".whl");
          if (broken && wheel) return route.fulfill({ body: "tampered" });
          if (live) return route.continue();
          if (wheel && !wheels) return route.abort();
          await route.fulfill({
            path: wheel
              ? path.join(wheels, name)
              : require.resolve("pyodide/" + name),
            headers: { "access-control-allow-origin": "*" },
          });
        },
      );
      const settings = await browser.newPage();
      settings.setDefaultTimeout(15000);
      await settings.goto(
        new URL("options.html#AI%20Assistant", panel.url()).href,
      );
      const area = settings.locator("#assistant-python");
      await area.getByText(/Optional packages/).click();
      const choose = (name) =>
        area.getByRole("checkbox", { name: new RegExp(name, "i") }).click();
      if (optional) {
        for (const name of ["html5lib", "lxml", "regex", "dateutil"])
          await choose(name);
      } else await choose("Beautiful Soup");
      assert.equal(downloads.length, 0);
      await area
        .getByRole("button", { name: "Install offline Python" })
        .click();
      await area
        .getByText(/Ready for the next/)
        .waitFor({ timeout: 45000 })
        .catch(async (e) => {
          throw Error((await area.textContent()) + e.message);
        });
      return { settings, area, choose };
    }
    device = await start(root, "desktop");
    const { browser, panel, run, ok, page, sync } = device;
    // Probe the manifest sandbox itself while online with a synthetic
    // worker. Even code with access to worker globals should have no egress.
    let external = 0;
    await browser.route("https://offline-probe.invalid/**", (route) => {
      external++;
      return route.fulfill({
        body: "",
        headers: { "access-control-allow-origin": "*" },
      });
    });
    const isolated = await panel.evaluate(async () => {
      const frame = document.createElement("iframe");
      frame.src = chrome.runtime.getURL("python-frame.html");
      const { port1, port2 } = new MessageChannel();
      const worker = new TextEncoder().encode(`
        onmessage=async({ports})=>{
          let blocked=false;
          try{await fetch("https://offline-probe.invalid/request");}catch{blocked=true;}
          ports[0].postMessage({blocked,origin:self.origin,chrome:!!self.chrome?.runtime,document:typeof document});
        }
      `).buffer;
      try {
        return await new Promise((resolve) => {
          port1.onmessage = (event) => {
            if (event.data === "ready")
              port1.postMessage({ worker, job: { files: {} } }, [worker]);
            else resolve(event.data);
          };
          frame.onload = () =>
            frame.contentWindow.postMessage("offline-python", "*", [port2]);
          document.body.appendChild(frame);
        });
      } finally {
        port1.close();
        frame.remove();
      }
    });
    assert.deepEqual(isolated, {
      blocked: true,
      origin: "null",
      chrome: false,
      document: "undefined",
    });
    assert.equal(external, 0);
    console.log(
      "PASS sandbox denies an online request and has no extension APIs",
    );
    const script = (code, extra = {}) => ({
      code,
      saved: null,
      parameter: null,
      format: "html",
      ...extra,
    });
    assert.match((await run("python_run", script("2+2"))).error, /disabled/);
    assert.match((await run("python_list")).error, /disabled/);
    const { settings, area, choose } = await installer(device);
    if (!optional) {
      broken = true;
      await choose("Beautiful Soup");
      await area
        .getByRole("button", { name: "Apply or repair packages" })
        .click();
      await area.getByText(/Checksum did not match/).waitFor();
      broken = false;
    }
    await page.bringToFront();
    const count = downloads.length;
    assert(count >= 2);
    console.log(
      "PASS explicit installation, verified files, no speculative network",
      count,
    );
    await browser.setOffline(true);
    const begin = Date.now();
    const code = optional
      ? 'from bs4 import BeautifulSoup\nprint(BeautifulSoup(page, "html.parser").find("h1").get_text(), parameter)'
      : 'print(page.count("<h1>"), parameter)';
    const valid = optional ? code : "print(len(page), parameter)";
    const first = await ok(
      "python_run",
      script(valid + " # private note", { parameter: "private-input" }),
    );
    console.log("Offline invocation", Date.now() - begin, "ms");
    assert.match(
      first.output,
      optional ? /Search catalog private-input/ : /^\d+ private-input/,
    );
    assert.equal(first.workflow.storage, "synced", JSON.stringify(first));
    const saved = first.workflow.id;
    const published = await sync();
    assert.doesNotMatch(
      JSON.stringify(published),
      /private|Search catalog|auth|csrf|secret|books\.example/i,
    );
    const listed = await ok("python_list");
    assert.equal(listed.scripts[0].id, saved);
    assert.deepEqual(
      listed.packages.sort(),
      optional
        ? ["beautifulsoup4", "html5lib", "lxml", "python-dateutil", "regex"]
        : [],
    );
    const verify = await ok(
      "python_run",
      script(
        "import js\nprint(hasattr(js,'fetch'),hasattr(js,'chrome'),hasattr(js,'document'),hasattr(js,'WebSocket'))\nprint(page)",
      ),
    );
    assert.match(verify.output, /False False False False/);
    assert.doesNotMatch(
      verify.output,
      /other-secret|csrf|private-token|password-secret|approved text/,
    );
    assert.match(verify.output, /Search catalog/);
    if (optional) {
      const result = await ok(
        "python_run",
        script(
          "import html5lib, lxml.etree, dateutil, regex\nprint(regex.findall('catalog', page))",
        ),
      );
      assert.match(result.output, /catalog/);
    }
    const privateCode = await ok(
      "python_run",
      script("print('private-literal')"),
    );
    assert.match(privateCode.workflow, /wasn’t saved/);
    assert.equal(Object.keys(await sync()).length, 1);
    const long = await ok("python_run", script("print('x'*30000)"));
    assert.equal(long.output.length, 16000);
    assert(long.truncated);
    assert.equal(downloads.length, count);
    console.log(
      "PASS offline tab input, clean HTML, no JS globals, bounded results, parameter-only sync",
    );
    const stalled = run("python_run", script("while True: pass"));
    await panel.waitForSelector("iframe", { state: "attached" });
    await panel.evaluate(() => abort.abort());
    assert.match((await stalled).error, /stop|abort/i);
    assert.equal(await panel.locator("iframe").count(), 0);
    await device.setup();
    const expiry = await run("python_run", script("while True: pass"));
    assert.match(expiry.error, /exceeded|too long/);
    assert.equal(await panel.locator("iframe").count(), 0);
    console.log("PASS stop, timeout and cleanup");
    const changed = run("python_run", script("len(page)"));
    await panel.waitForSelector("iframe", { state: "attached" });
    await page.reload();
    assert.match((await changed).error, /changed|unavailable|revoked/i);
    await device.setup();
    await panel.evaluate(() => api.saveControls({ memory: false }));
    assert.match(
      (await run("python_run", script(null, { saved }))).error,
      /disabled/,
    );
    await panel.evaluate(() => api.saveControls({ memory: true }));
    await browser.setOffline(false);
    downloads.length = 0;
    second = await start(root, "laptop");
    await second.panel.evaluate(
      (data) => chrome.storage.sync.set(data),
      published,
    );
    await installer(second);
    await second.page.bringToFront();
    await second.page.evaluate(
      () => (document.querySelector("h1").textContent = "Different catalog"),
    );
    await second.browser.setOffline(true);
    const replay = await second.ok(
      "python_run",
      script(null, { saved, parameter: "fresh" }),
    );
    assert.match(
      replay.output,
      optional ? /Different catalog fresh/ : /^\d+ fresh/,
    );
    assert.doesNotMatch(replay.output, /private-input/);
    await second.panel.evaluate(async () =>
      api.clearWorkspace(await api.workspaceContext()),
    );
    assert.deepEqual((await second.ok("python_list")).scripts, []);
    await settings.bringToFront();
    await area.getByRole("button", { name: "Remove Python" }).click();
    await area.getByText(/Removed from this device/).waitFor();
    assert.match((await run("python_run", script("1"))).error, /disabled/);
    console.log(
      "PASS document and memory checks, second-device replay, clear and remove",
    );
  } finally {
    await second?.browser.close();
    await device?.browser.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
