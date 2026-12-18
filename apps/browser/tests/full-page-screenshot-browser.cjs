const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const sharp = require("sharp");

const fixture = `<!doctype html><title>Full-page screenshot fixture</title>
<style>html,body{margin:0}body{background:#235fad}.range{height:600px}
.range:nth-of-type(even){background:#888} .range:last-of-type{background:#9c4118}</style>
<textarea aria-label="Paste"></textarea>
${Array.from({ length: 10 }, (_, index) => `<div class="range">Selectable marker ${index}</div>`).join("")}
<script>
  window.pasted = null;
  document.addEventListener("paste", async (event) => {
    let text = event.clipboardData.getData("text/plain");
    const file = event.clipboardData.files[0];
    window.pasted = { text, types: [...event.clipboardData.types], bytes: file ? [...new Uint8Array(await file.arrayBuffer())] : [] };
    event.preventDefault();
  });
</script>`;

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-full-page-"));
  const installed = path.resolve(".output/chrome-mv3");
  const extension = path.join(root, "extension");
  const server = http.createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(
      request.url === "/large"
        ? fixture.replace("height:600px", "height:3400px")
        : fixture,
    );
  });
  let context;
  try {
    await fs.cp(installed, extension, { recursive: true });
    const manifestPath = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    const visible = manifest.commands["clipboard-copy-screenshot"];
    assert.equal(visible.suggested_key, "Alt+S");
    assert.match(visible.description, / - Alt\+S$/);
    assert.equal(
      Object.keys(manifest.commands).filter((id) => id.includes("full-page"))
        .length,
      1,
    );
    // Reproduce the old saved shortcut in a test profile without changing
    // the keys assigned in the user's Chrome profile.
    visible.suggested_key = "Alt+Shift+S";
    // Playwright opens an extension page rather than clicking Chrome's toolbar.
    // Chrome requires activeTab or all-sites access for captureVisibleTab.
    manifest.host_permissions = ["<all_urls>"];
    manifest.permissions.push("downloads");
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (name) => name !== "downloads",
    );
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = "http://127.0.0.1:" + server.address().port;
    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: process.env.FULL_PAGE_HEADED !== "1",
        viewport: { width: 800, height: 600 },
        deviceScaleFactor: Number(process.env.FULL_PAGE_SCALE || "1"),
        downloadsPath: root,
        args: [
          ...(process.env.FULL_PAGE_WAYLAND === "1"
            ? ["--ozone-platform=wayland"]
            : []),
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    context.setDefaultTimeout(15000);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const base = "chrome-extension://" + new URL(worker.url()).host;
    const source = context.pages()[0];
    const settings = await context.newPage();
    await settings.goto(base + "/options.html#Screenshots");
    await settings.getByRole("combobox", { name: "Capture method" }).waitFor();
    await settings.getByText(/Chrome currently uses/).waitFor();
    if (process.env.MODS_UI_ARTIFACTS)
      await settings.screenshot({
        path: path.join(process.env.MODS_UI_ARTIFACTS, "capture-method.png"),
        fullPage: true,
      });
    // Exercise capturing immediately after foregrounding a tab loaded in the background.
    await settings.bringToFront();
    await source.goto(url);
    const cdp = await context.newCDPSession(source);
    async function invoke(command) {
      await source.bringToFront();
      return settings.evaluate(
        (command) =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "run-command",
            command,
          }),
        command,
      );
    }
    async function shadowNode(text) {
      const { root } = await cdp.send("DOM.getDocument", {
        depth: -1,
        pierce: true,
      });
      function find(node) {
        if (
          typeof text === "string"
            ? node.childNodeCount === 1 &&
              node.children?.[0]?.nodeValue === text
            : text(node)
        )
          return node;
        for (const child of [
          ...(node.children ?? []),
          ...(node.shadowRoots ?? []),
        ]) {
          const result = find(child);
          if (result) return result;
        }
      }
      return find(root);
    }
    async function waitText(text, previous) {
      for (let i = 0; i < 180; i++) {
        const node = await shadowNode(text);
        if (node && node.backendNodeId !== previous) return node;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const status = await shadowNode(
        (node) => node.localName === "p" && node.attributes?.includes("status"),
      );
      throw Error(
        `Could not find ${text}. Panel status: ${status?.children?.[0]?.nodeValue}`,
      );
    }
    async function click(text) {
      const node = await waitText(text);
      const { model } = await cdp.send("DOM.getBoxModel", {
        nodeId: node.nodeId,
      });
      await source.mouse.click(
        (model.content[0] + model.content[4]) / 2,
        (model.content[1] + model.content[5]) / 2,
      );
    }
    async function paste() {
      await source.bringToFront();
      await source.evaluate(() => {
        window.pasted = null;
      });
      await source.getByRole("textbox", { name: "Paste" }).focus();
      await source.keyboard.press("Control+V");
      await source.waitForFunction(() => window.pasted !== null);
      const result = await source.evaluate(() => window.pasted);
      if (result.bytes.length) assert.deepEqual(result.types, ["Files"]);
      return result;
    }
    await source.evaluate(() => scrollTo(0, 120));
    const timings = {};
    for (const mode of ["fast", "scroll"]) {
      const previous = (await shadowNode("Full-page screenshot copied."))
        ?.backendNodeId;
      const start = performance.now();
      assert.equal((await invoke("copy-full-page-" + mode)).ok, true);
      await waitText("Full-page screenshot copied.", previous);
      timings[mode] = Math.round(performance.now() - start);
      assert.equal(await source.evaluate(() => scrollY), 120);
      const { bytes } = await paste();
      const image = sharp(Buffer.from(bytes));
      const metadata = await image.metadata();
      assert.ok(metadata.height > 6000);
      const px = await image
        .extract({ left: 300, top: metadata.height - 70, width: 1, height: 1 })
        .removeAlpha()
        .raw()
        .toBuffer();
      assert.deepEqual(
        [...px],
        [156, 65, 24],
        `${mode} captures the last section`,
      );
      await source.evaluate(() => scrollTo(0, 120));
    }
    console.log("Full-page capture to clipboard (ms)", timings);
    if (process.env.FULL_PAGE_CAPTURE_ONLY === "1") return;
    const [editor] = await Promise.all([
      context.waitForEvent("page"),
      click("Open crop editor"),
    ]);
    await editor.getByRole("heading", { name: "Crop screenshot" }).waitFor();
    if (process.env.MODS_UI_ARTIFACTS)
      await editor.screenshot({
        path: path.join(process.env.MODS_UI_ARTIFACTS, "crop.png"),
      });
    await editor.getByRole("spinbutton", { name: "Width" }).fill("200");
    await editor.getByRole("spinbutton", { name: "Height" }).fill("200");
    await editor.getByRole("button", { name: "Copy crop" }).click();
    await editor.getByText(/Crop copied\. PNG/).waitFor();
    const cropped = await sharp(Buffer.from((await paste()).bytes)).metadata();
    assert.equal(cropped.width, 200);
    assert.equal(cropped.height, 200);

    console.log("Crop clipboard pixels verified");
    await cdp.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: root,
    });
    await editor.bringToFront();
    const button = (name) => editor.getByRole("button", { name, exact: true });
    const preview = editor.getByLabel("Screenshot preview");
    const field = (name) => editor.getByRole("spinbutton", { name });
    await editor.keyboard.press("Escape");
    assert.equal(await editor.locator(".studio-selection").count(), 0);
    await button("Fit page").click();
    assert.ok((await preview.boundingBox()).height < 600);
    await button("Fit width").click();
    const rect = await preview.boundingBox();
    const drag = async (x, y, x2, y2) => {
      await editor.mouse.move(rect.x + x, rect.y + y);
      await editor.mouse.down();
      await editor.mouse.move(rect.x + x2, rect.y + y2, { steps: 5 });
      await editor.mouse.up();
    };
    await drag(40, 40, 310, 260);
    assert.equal(await editor.locator(".studio-handle").count(), 8);
    const left = Number(await field("Left").inputValue());
    await editor.keyboard.press("Shift+ArrowRight");
    assert.equal(Number(await field("Left").inputValue()), left + 10);
    await editor.keyboard.press("Control+z");
    assert.equal(Number(await field("Left").inputValue()), left);
    await editor.keyboard.press("Control+Shift+z");
    assert.equal(Number(await field("Left").inputValue()), left + 10);
    const corner = await editor.locator('[data-handle="se"]').boundingBox();
    const oldWidth = await field("Width").inputValue();
    await editor.mouse.move(corner.x + 9, corner.y + 9);
    await editor.mouse.down();
    await editor.mouse.move(corner.x + 39, corner.y + 29);
    assert.notEqual(await field("Width").inputValue(), oldWidth);
    await editor.keyboard.press("Escape");
    await editor.mouse.up();
    assert.equal(await field("Width").inputValue(), oldWidth);
    const handle = await editor.locator(".studio-move").boundingBox();
    await drag(
      handle.x + 10 - rect.x,
      handle.y + 10 - rect.y,
      handle.x + 35 - rect.x,
      handle.y + 35 - rect.y,
    );
    assert.ok(Number(await field("Left").inputValue()) > left + 10);
    await editor.keyboard.press("Escape");
    await drag(40, 40, 310, 260);
    const width = Number(await field("Width").inputValue());
    const height = Number(await field("Height").inputValue());
    for (const name of ["Pen", "Arrow", "Rectangle", "Highlight", "Redact"]) {
      await button(name).click();
      await drag(65, 65, 145, 130);
    }
    await button("Text").click();
    await editor.getByLabel("Text label").fill("Review");
    await editor.mouse.click(rect.x + 80, rect.y + 180);
    assert.equal(await preview.locator("svg text").textContent(), "Review");
    assert.equal(await preview.locator("svg path").count(), 5);
    await button("Crop").click();
    if (process.env.MODS_UI_ARTIFACTS)
      await editor.screenshot({
        path: path.join(process.env.MODS_UI_ARTIFACTS, "marked.png"),
      });
    await editor.keyboard.press("Control+c");
    await editor.getByText(/Crop copied\. PNG/).waitFor();
    async function checkBlack(bytes) {
      const px = await sharp(Buffer.from(bytes))
        .extract({
          left: Math.floor(width / 5),
          top: Math.floor(height / 5),
          width: 1,
          height: 1,
        })
        .removeAlpha()
        .raw()
        .toBuffer();
      assert.deepEqual([...px], [0, 0, 0]);
    }
    await checkBlack((await paste()).bytes);
    await editor.bringToFront();
    await editor.keyboard.press("Control+s");
    await editor.getByText("PNG saved.").waitFor();
    const savedPng = await worker.evaluate(
      async () =>
        (await chrome.downloads.search({ state: "complete" })).find((item) =>
          item.filename.endsWith(".png"),
        ).filename,
    );
    await checkBlack(await fs.readFile(savedPng));
    await editor.getByRole("button", { name: /Copy smaller/ }).click();
    await editor.getByText(/Smaller copy ready/).waitFor();
    const reduced = await sharp(Buffer.from((await paste()).bytes)).metadata();
    assert.equal(reduced.width, Math.floor(width / 2));
    assert.equal(reduced.height, Math.floor(height / 2));
    await editor.bringToFront();
    await editor.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await editor.waitForFunction(
      () =>
        document.querySelector(".studio-dock").getBoundingClientRect().top >=
        document.querySelector(".studio-image").getBoundingClientRect().bottom,
    );
    await button("100%").click();
    await editor.setViewportSize({ width: 390, height: 700 });
    await editor.evaluate(() =>
      scrollTo(document.body.scrollWidth, document.body.scrollHeight),
    );
    const dock = await editor.locator(".studio-dock").boundingBox();
    assert.ok(dock.x >= 0 && dock.x + dock.width <= 390);
    await editor.setViewportSize({ width: 800, height: 600 });
    await editor.evaluate(() =>
      Object.defineProperty(navigator.clipboard, "write", {
        value: () => Promise.reject(Error("Denied")),
      }),
    );
    await button("Copy crop").click();
    await editor.getByText(/Could not copy/).waitFor();
    await source.bringToFront();
    await click("Save PDF & copy path");
    await waitText("PDF saved and its path copied.");
    const saved = (await paste()).text;
    assert.ok(path.isAbsolute(saved));
    assert.match(saved, /\.pdf$/);
    assert.equal(
      saved,
      (
        await worker.evaluate(() =>
          chrome.downloads.search({ state: "complete" }),
        )
      )[0].filename,
    );
    await fs.access(saved);
    assert.match(
      execFileSync("pdfinfo", [saved], { encoding: "utf8" }),
      /Pages:\s+([2-9]|\d{2})/,
    );
    const layout = await shadowNode(
      (node) =>
        node.localName === "select" && node.attributes?.includes("PDF layout"),
    );
    assert.ok(layout);
    const { object } = await cdp.send("DOM.resolveNode", {
      nodeId: layout.nodeId,
    });
    await cdp.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: "function() { this.value = 'print-pdf'; }",
    });
    await click("Save PDF & copy path");
    for (let i = 0; i < 150; i++) {
      if (
        (
          await worker.evaluate(() =>
            chrome.downloads.search({ state: "complete" }),
          )
        ).length === 2
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await waitText("PDF saved and its path copied.");
    const printFile = (await paste()).text;
    assert.notEqual(printFile, saved);
    assert.match(
      execFileSync("pdftotext", [printFile, "-"], { encoding: "utf8" }),
      /Selectable marker 9/,
    );
    // A web app with a stationary shell, sticky toolbar and late results.
    // A viewport-only capture of the document cannot see the last section.
    await source.goto(url + "/nested");
    const startSize = await source.evaluate(() => {
      document.documentElement.style.overflow = "hidden";
      document.documentElement.style.filter = "opacity(1)";
      const panel = document.createElement("main");
      panel.style.cssText =
        "position:fixed;inset:44px 25px 15px 85px;overflow:auto;border:2px solid white;background:#235fad";
      const header = document.createElement("header");
      header.style.cssText =
        "position:sticky;top:0;height:36px;background:#00ee66";
      panel.append(
        header,
        ...Array.from(document.querySelectorAll(".range")).slice(0, 3),
      );
      for (const other of document.querySelectorAll(".range")) other.remove();
      document.body.append(panel);
      panel.scrollTop = 112;
      panel.addEventListener("scroll", () => {
        if (panel.scrollTop < 200 || panel.childElementCount > 4) return;
        const last = document.createElement("div");
        last.className = "range";
        panel.append(last);
      });
      return { width: panel.clientWidth, height: panel.scrollHeight };
    });
    assert.equal((await invoke("copy-full-page-screenshot")).ok, true);
    await waitText("Full-page screenshot copied.");
    assert.ok(
      await shadowNode(
        (node) =>
          node.localName === "p" &&
          node.children?.[0]?.nodeValue.endsWith("Main panel"),
      ),
    );
    assert.deepEqual(
      await source.evaluate(() => [
        document.querySelector("main").scrollTop,
        document.querySelector("header").style.top,
      ]),
      [112, "0px"],
    );
    const panelClipboard = Buffer.from((await paste()).bytes);
    const panelImage = sharp(panelClipboard);
    if (process.env.MODS_UI_ARTIFACTS)
      await panelImage
        .clone()
        .toFile(path.join(process.env.MODS_UI_ARTIFACTS, "nested.png"));
    const panelSize = await panelImage.metadata();
    const scale = await source.evaluate(() => devicePixelRatio);
    assert.equal(panelSize.width, Math.ceil(startSize.width * scale));
    assert.equal(panelSize.height, Math.ceil((startSize.height + 600) * scale));
    for (const [top, color] of [
      [10, [0, 238, 102]],
      [550, [35, 95, 173]],
      [880, [136, 136, 136]],
      [2390, [156, 65, 24]],
    ]) {
      const value = await panelImage
        .clone()
        .extract({
          left: 100,
          top: Math.floor(top * scale),
          width: 1,
          height: 1,
        })
        .removeAlpha()
        .raw()
        .toBuffer();
      assert.deepEqual([...value], color, "scrolling panel row " + top);
    }
    await source.setViewportSize({ width: 320, height: 180 });
    await source.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    const action = await waitText("Open crop editor");
    await cdp.send("DOM.scrollIntoViewIfNeeded", { nodeId: action.nodeId });
    const { model: box } = await cdp.send("DOM.getBoxModel", {
      nodeId: action.nodeId,
    });
    assert.ok(
      box.border[0] >= 0 &&
        box.border[1] >= 0 &&
        box.border[4] <= 320 &&
        box.border[5] <= 180,
    );
    if (process.env.MODS_UI_ARTIFACTS)
      await source.screenshot({
        path: path.join(process.env.MODS_UI_ARTIFACTS, "panel.png"),
      });
    await source.setViewportSize({ width: 800, height: 600 });
    console.log(
      "Auto capture verified nested scrolling, sticky toolbar, lazy growth and a short viewport",
    );
    await source.goto(url + "/large");
    assert.equal((await invoke("copy-full-page-fast")).ok, true);
    await waitText(
      "Full page captured. Open the crop editor to copy a smaller image or save the full PDF.",
    );
    assert.ok(
      panelClipboard.equals(Buffer.from((await paste()).bytes)),
      "Oversized image preserves the clipboard",
    );
    const [largeEditor] = await Promise.all([
      context.waitForEvent("page"),
      click("Open crop editor"),
    ]);
    await largeEditor.getByRole("button", { name: "Copy crop" }).waitFor();
    assert.equal(
      await largeEditor.getByRole("button", { name: "Copy crop" }).isDisabled(),
      true,
    );
    await largeEditor.getByRole("button", { name: /Copy smaller/ }).click();
    await largeEditor.getByText(/Smaller copy ready/).waitFor();
    const smallerPage = await sharp(
      Buffer.from((await paste()).bytes),
    ).metadata();
    assert.ok(smallerPage.height <= 16384 && smallerPage.height > 1000);
    await largeEditor.close();
    await source.goto(url);
    await source.evaluate(() => scrollTo(0, 120));
    assert.equal((await invoke("copy-full-page-scroll")).ok, true);
    await click("Cancel");
    await waitText("Full-page capture canceled.");
    assert.equal(await source.evaluate(() => scrollY), 120);
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true,
      });
      await chrome.tabs.setZoom(tab.id, 1.25);
    });
    assert.equal((await invoke("copy-full-page-fast")).ok, true);
    await waitText("Full-page screenshot copied.");
    const zoomed = sharp(Buffer.from((await paste()).bytes));
    const zoomedSize = await zoomed.metadata();
    assert.ok(zoomedSize.height > 6000);
    const lastPixel = await zoomed
      .extract({ left: 300, top: zoomedSize.height - 70, width: 1, height: 1 })
      .removeAlpha()
      .raw()
      .toBuffer();
    assert.deepEqual([...lastPixel], [156, 65, 24]);
    console.log(
      "PASS full-page capture, browser zoom, clipboard limits, cancellation, crop, and both PDF layouts",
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
