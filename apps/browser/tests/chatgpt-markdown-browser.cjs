const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { chromium } = require("playwright");

const origin = "https://chatgpt.com";
const copy = "copy-chatgpt-markdown";
const download = "download-chatgpt-markdown";

const makeTurn = (index, html) => {
  const role = index % 2 ? "assistant" : "user";
  return `<article data-testid="conversation-turn-${index + 1}" data-turn-id="turn-${index}" data-turn="${role}">
    <div data-message-author-role="${role}" data-message-id="message-${index}">${html}</div>
  </article>`;
};
const turnCount = 24;
const virtualTurns = Array.from({ length: turnCount }, (_, i) =>
  makeTurn(i, `<p>Turn ${String(i + 1).padStart(2, "0")}.</p>`),
);
const formattedTurns = [
  makeTurn(0, '<div class="whitespace-pre-wrap">First line\nSecond line</div>'),
  makeTurn(
    1,
    `<div class="markdown"><h3>Answer</h3><p><strong>Yes</strong>, see <a href="https://example.test/resource">reference</a>.</p>
     <ul><li>A list item</li></ul>
     <table><thead><tr><th>One</th><th>Two</th></tr></thead><tbody><tr><td>α</td><td>β</td></tr></tbody></table>
     <table><tr><td>Headerless | data</td><td>Number</td></tr><tr><td>Value</td><td>3</td></tr></table>
     <pre><span>typescript</span><button>Copy code</button><code class="language-ts">const n = 42;</code></pre>
     <p><del>Old</del> <span class="katex"><annotation encoding="application/x-tex">a^2</annotation><span aria-hidden="true">fake math</span></span></p>
     <img alt="Diagram" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
     <p><a href="javascript:void(0)">Unsafe link</a><span hidden>Hidden text</span></p>
     <button>Try again</button></div>`,
  ),
  makeTurn(2, "<p>Follow-up question</p>"),
  makeTurn(3, "<p>Last response</p>"),
];

function fixture(kind) {
  const virtual = ["long", "shells", "gap"].includes(kind);
  const turns =
    kind === "empty"
      ? []
      : kind === "missing-shell"
        ? formattedTurns.map((turn, index) =>
            index === 1
              ? turn.replace(/>[^]*?<\/article>$/, "></article>")
              : turn,
          )
        : formattedTurns;
  return `<!doctype html><meta charset="utf-8"><title>◌ Roadmap / Markdown: example | ChatGPT</title>
    <style>body{margin:0}#thread{height:420px;overflow:auto;overflow-anchor:none}
    article{height:${virtual ? 180 : 330}px;box-sizing:border-box}</style>
    <main><div id="thread">${virtual ? "" : turns.join("")}
    </div><form><textarea aria-label="Draft">Unsent draft</textarea>
      ${kind === "streaming" ? '<button type="button" data-testid="stop-button">Stop</button>' : ""}
    </form></main>
    <script>
      const thread = document.getElementById('thread');
      document.addEventListener('paste', (event) => {
        window.pasted = event.clipboardData.getData('text/plain');
        event.preventDefault();
      });
      ${
        virtual
          ? `
        const turns = ${JSON.stringify(virtualTurns)};
        const row = 180;
        let timer;
        function render() {
          let start = Math.max(0, Math.floor(thread.scrollTop / row) - 1);
          let end = Math.min(turns.length, Math.ceil((thread.scrollTop + thread.clientHeight) / row) + 1);
          if (${kind === "gap"} && start >= 4 && start < 13) { start = 13; end = 16; }
          thread.innerHTML = ${kind === "shells"}
            ? turns.map((turn, index) => index < start || index >= end ? turn.slice(0, turn.indexOf('>') + 1) + '</article>' : turn).join('')
            : '<div style="height:' + start * row + 'px"></div>' + turns.slice(start, end).join('') + '<div style="height:' + (turns.length - end) * row + 'px"></div>';
        }
        thread.addEventListener('scroll', () => { clearTimeout(timer); timer = setTimeout(render, 105); });
        thread.innerHTML = '<div style="height:' + turns.length * row + 'px"></div>';
        thread.scrollTop = 1280;
        render();
      `
          : ""
      }
    </script>`;
}

async function readDownload(file) {
  for (let attempts = 0; attempts < 50; attempts++) {
    try {
      return await fs.readFile(file, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error("The Markdown download did not complete");
}

(async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-chatgpt-markdown-"),
  );
  let context;
  try {
    const extension = path.resolve(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
    );
    const manifestFile = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
    assert.ok(manifest.permissions.includes("activeTab"));
    assert.ok(!manifest.host_permissions?.length);
    assert.ok(!manifest.permissions.includes("downloads"));
    assert.ok(manifest.commands[`clipboard-${copy}`]);
    assert.ok(manifest.commands[`clipboard-${download}`]);
    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        downloadsPath: root,
        args: [
          "--enable-unsafe-extension-debugging",
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    context.setDefaultTimeout(8000);
    await context.route(origin + "/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: fixture(new URL(route.request().url()).pathname.split("/").pop()),
      }),
    );
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const extensionId = new URL(worker.url()).host;
    const extensionUrl = `chrome-extension://${extensionId}`;
    const source = context.pages()[0];
    await source.goto(origin + "/c/static");
    const cdp = await context.browser().newBrowserCDPSession();
    await cdp.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: root,
    });
    const popup = await context.newPage();
    await popup.goto(extensionUrl + "/popup.html");
    await popup
      .getByRole("button", { name: "Command palette", exact: true })
      .click();
    const search = popup.getByRole("combobox", { name: "Search Browser Mods" });
    await search.fill("chatgpt conversation as markdown");
    await popup
      .getByRole("option", { name: /Copy ChatGPT conversation as Markdown/ })
      .waitFor();
    await popup
      .getByRole("option", {
        name: /Download ChatGPT conversation as Markdown/,
      })
      .waitFor();
    if (process.env.MODS_CHATGPT_EXPORT_SCREENSHOT)
      await popup.screenshot({
        path: process.env.MODS_CHATGPT_EXPORT_SCREENSHOT,
      });

    const message = (caller, command) =>
      caller.evaluate(
        (command) =>
          chrome.runtime.sendMessage({
            target: "background",
            type: "run-command",
            command,
          }),
        command,
      );
    async function invoke(command) {
      await source.bringToFront();
      return message(popup, command);
    }
    async function clipboard() {
      await source.evaluate(() => {
        window.pasted = undefined;
      });
      await source.getByRole("textbox", { name: "Draft" }).press("Control+V");
      await source.waitForFunction(() => typeof window.pasted === "string");
      return source.evaluate(() => window.pasted);
    }
    const scrollPosition = () =>
      source.locator("#thread").evaluate((element) => element.scrollTop);
    assert.equal((await invoke(copy)).code, "chatgpt_export_access");
    // Use Chrome's toolbar-action gesture and the unmodified manifest.
    const { targetInfos } = await cdp.send("Target.getTargets", {
      filter: [{ type: "tab" }],
    });
    const target = targetInfos.find(({ url }) => url === source.url());
    assert.ok(target);
    await cdp.send("Extensions.triggerAction", {
      id: extensionId,
      targetId: target.targetId,
    });
    const staticStart = performance.now();
    await source.locator("#thread").evaluate((element) => {
      element.scrollTop = 330;
    });
    assert.deepEqual(await invoke(copy), { ok: true });
    console.log(
      `ChatGPT Markdown formatted copy completed in ${Math.round(performance.now() - staticStart)} ms`,
    );
    assert.equal(await scrollPosition(), 330);
    const markdown = await clipboard();
    assert.match(markdown, /^# Roadmap \/ Markdown: example\n/);
    assert.match(markdown, /## You\n\nFirst line {2}\nSecond line/);
    assert.match(
      markdown,
      /## ChatGPT\n\n### Answer\n\n\*\*Yes\*\*, see \[reference\]\(https:\/\/example.test\/resource\)\./,
    );
    assert.match(markdown, /- +A list item\n/);
    assert.match(markdown, /\| One \| Two \|[\s\S]+\| α \| β \|/);
    assert.match(
      markdown,
      /\| Headerless \\\| data \| Number \|\n\| --- \| --- \|/,
    );
    assert.match(markdown, /```ts\nconst n = 42;\n```/);
    assert.match(markdown, /~Old~ \$a\^2\$/);
    assert.match(markdown, /Diagram/);
    assert.match(markdown, /Follow-up question[\s\S]+Last response/);
    assert.doesNotMatch(
      markdown,
      /Copy code|Try again|Hidden text|javascript:|fake math|Unsent draft/,
    );
    assert.equal(
      await source.getByRole("textbox", { name: "Draft" }).inputValue(),
      "Unsent draft",
    );

    assert.deepEqual(await invoke(download), { ok: true });
    const file = path.join(root, "ChatGPT - Roadmap Markdown example.md");
    assert.equal(await readDownload(file), markdown);

    await source.goto(origin + "/g/g-project/c/long");
    assert.ok((await source.locator("article").count()) < turnCount);
    const virtualStart = performance.now();
    assert.deepEqual(await invoke(copy), { ok: true });
    console.log(
      `ChatGPT Markdown virtualized copy completed in ${Math.round(performance.now() - virtualStart)} ms`,
    );
    assert.equal(await scrollPosition(), 1280);
    const complete = await clipboard();
    assert.deepEqual(
      Array.from(complete.matchAll(/Turn (\d+)\./g), ([, index]) =>
        Number(index),
      ),
      Array.from({ length: turnCount }, (_, i) => i + 1),
    );
    await source.goto(origin + "/c/shells");
    assert.equal(await source.locator("article").count(), turnCount);
    assert.ok((await source.locator("[data-message-id]").count()) < turnCount);
    assert.deepEqual(await invoke(copy), { ok: true });
    assert.equal(await scrollPosition(), 1280);
    assert.equal(await clipboard(), complete);

    const options = await context.newPage();
    await options.goto(extensionUrl + "/options.html");
    await source.bringToFront();
    assert.equal(await message(options, copy), undefined);
    await options.close();

    for (const [kind, code] of [
      ["gap", "chatgpt_export_incomplete"],
      ["missing-shell", "chatgpt_export_incomplete"],
      ["empty", "chatgpt_export_empty"],
      ["streaming", "chatgpt_export_streaming"],
    ]) {
      await source.goto(origin + "/c/" + kind);
      const before = await scrollPosition();
      assert.equal((await invoke(copy)).code, code);
      assert.equal(await scrollPosition(), before);
      assert.equal(await clipboard(), complete);
    }
    await source.goto(origin + "/");
    assert.equal((await invoke(download)).code, "chatgpt_export_target");

    await source.goto(origin + "/c/long");
    const pending = invoke(copy);
    await source.waitForFunction(
      () => document.getElementById("thread").scrollTop !== 1280,
    );
    await source.evaluate(() => history.pushState({}, "", "/c/switched"));
    assert.equal((await pending).code, "chatgpt_export_changed");
    assert.equal(await clipboard(), complete);
    console.log("ChatGPT Markdown packaged browser check passed");
  } finally {
    await context?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
