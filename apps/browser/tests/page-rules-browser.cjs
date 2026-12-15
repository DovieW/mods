const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { actionPopup } = require("./action-popup.cjs");

async function select(page, name, value) {
  await page.getByRole("combobox", { name }).click();
  await page.getByRole("option", { name: value, exact: true }).click();
}

(async () => {
  const temporary = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-page-rules-"),
  );
  const extension = path.join(temporary, "extension");
  const hits = [];
  const server = http.createServer((request, response) => {
    hits.push(request.url);
    response.setHeader("Cache-Control", "no-store");
    const origin = `http://localhost:${server.address().port}`;
    if (request.url.startsWith("/pic")) {
      response.setHeader("Content-Type", "image/svg+xml");
      return response.end(
        '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12"/></svg>',
      );
    }
    if (request.url === "/mock/v1/chat/completions") {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        const payload = JSON.parse(body);
        assert.equal(payload.model, "fixture-model");
        assert.equal(payload.service_tier, undefined);
        assert.equal(payload.reasoning_effort, undefined);
        assert.match(payload.messages[1].content, /script.onload/);
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content:
                    "**Purpose:** Loads an optional script and removes the element.\n\n**Evidence:** " +
                    "Reads saved preferences and updates sidebar settings. ".repeat(
                      12,
                    ) +
                    "\n\n**Uncertainty:** Source attribution is uncertain.",
                },
              },
            ],
          }),
        );
      });
      return;
    }
    if (request.url === "/script.js") {
      response.setHeader("Content-Type", "text/javascript");
      return response.end('document.body.dataset.external = "loaded"');
    }
    if (
      request.url.startsWith("/library-") ||
      request.url === "/module-chunk" ||
      request.url === "/preloaded.mjs"
    ) {
      response.setHeader("Content-Type", "text/javascript");
      return response.end("export const ready = true;");
    }
    if (request.url === "/keep.js" || request.url === "/optional.js?build=5") {
      response.setHeader("Content-Type", "text/javascript");
      return response.end(
        request.url === "/keep.js"
          ? 'document.body.dataset.keep = "loaded"'
          : 'document.body.dataset.optional = "loaded"',
      );
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Content-Security-Policy", "object-src 'none'");
    const key = encodeURIComponent(request.url);
    const picker = request.url.startsWith("/script-picker")
      ? `<link rel="modulepreload" href="/module-chunk">
        <link rel="preload" as="script" href="/preloaded.mjs" onload="this.remove()">
        ${Array.from({ length: 9 }, (_, i) => `<script src="/library-${i}.js"></script>`).join("")}
        <script src="${origin}/keep.js"></script>
        <script>
          const script = document.createElement("script");
          script.src = "${origin}/optional.js?build=5#release";
          script.onload = () => script.remove();
          document.body.append(script);
        </script>`
      : "";
    response.end(`<title>Rule fixture</title>
      ${
        request.url.startsWith("/shortcut-protection")
          ? `<script>
        window.addEventListener("keydown", event => {
          if (event.ctrlKey && event.shiftKey && /^[a-z]$/i.test(event.key))
            document.body.dataset.intercepted = event.key.toLowerCase();
        }, true);
      </script>`
          : ""
      }
      <a href="/closed">Blocked navigation</a>
      <div class="ad">Sponsored</div>
      <img id="image" src="${origin}/pic-inline?${key}">
      <div style="width:16px;height:16px;background-image:url('${origin}/pic-bg?${key}')"></div>
      <script src="${origin}/script.js"></script>${picker}`);
  });
  let context;
  try {
    await new Promise((resolve) => server.listen(0, resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    const manifestFile = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
    manifest.host_permissions = ["http://*/*", "https://*/*"];
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
    context = await chromium.launchPersistentContext(
      path.join(temporary, "profile"),
      {
        channel: "chromium",
        headless: true,
        viewport: { width: 1280, height: 900 },
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    context.setDefaultTimeout(7000);
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const options = await context.newPage();
    await options.goto(
      `chrome-extension://${new URL(worker.url()).host}/options.html#Page%20rules`,
    );
    async function add(name, action, scope, source, detail) {
      await options
        .getByRole("button", { name: "Add rule", exact: true })
        .click();
      await options.getByLabel("Rule name").fill(name);
      if (action !== "Block image requests")
        await select(options, "Rule action", action);
      if (scope !== "Path prefix" && action !== "Block an external script")
        await select(options, "Page rule match type", scope);
      await options
        .getByLabel(
          scope === "Domain" ? "Matching domain" : "Matching page URL",
        )
        .fill(source);
      if (detail)
        await options.getByLabel(detail[0], { exact: true }).fill(detail[1]);
      await options
        .getByRole("button", { name: "Save rule", exact: true })
        .click();
      await options
        .getByRole("status")
        .filter({ hasText: "Page rule saved." })
        .waitFor()
        .catch(async (error) => {
          console.error(
            await options
              .locator("form")
              .evaluate((form) =>
                [...form.elements].map((e) => [
                  e.tagName,
                  e.name,
                  e.value,
                  e.disabled,
                  e.validationMessage,
                ]),
              ),
          );
          console.error(
            await options.locator("section#page-rules").innerText(),
          );
          console.error(
            await worker.evaluate(() => chrome.permissions.getAll()),
          );
          throw Error(
            `Could not save ${name}: ${await options.getByRole("alert").allTextContents()}`,
            { cause: error },
          );
        });
    }
    await add(
      "News images",
      "Block image requests",
      "Path prefix",
      base + "/news",
    );
    await add(
      "Allowed article",
      "Allow images",
      "Exact URL",
      base + "/news/allowed",
    );
    await add("Hide ads", "Hide an element", "Path prefix", base + "/news", [
      "CSS selector",
      ".ad",
    ]);
    await add("Closed site", "Block site", "Exact URL", base + "/closed", [
      "Block reason (optional)",
      "Blocked for this test.",
    ]);
    await add(
      "External script",
      "Block an external script",
      "Domain",
      "127.0.0.1",
      ["Resource URL", `http://localhost:${server.address().port}/script.js`],
    );
    await options
      .getByRole("checkbox", { name: "Mark links to blocked sites" })
      .click();
    await options.getByText("Link marking updated.").waitFor();

    const blocked = await context.newPage();
    const allowed = await context.newPage();
    const [blockedResponse] = await Promise.all([
      blocked.goto(base + "/news/story"),
      allowed.goto(base + "/news/allowed"),
    ]);
    assert.match(
      await blockedResponse.headerValue("content-security-policy"),
      /object-src 'none'/,
    );
    assert.equal(
      await blocked.locator("#image").evaluate((image) => image.naturalWidth),
      0,
    );
    assert.equal(
      await allowed.locator("#image").evaluate((image) => image.naturalWidth),
      12,
    );
    assert(!hits.includes("/pic-inline?%2Fnews%2Fstory"));
    assert(!hits.includes("/pic-bg?%2Fnews%2Fstory"));
    assert(hits.includes("/pic-bg?%2Fnews%2Fallowed"));
    assert.equal(
      await blocked.locator("body").getAttribute("data-external"),
      null,
    );
    await blocked.getByText("Sponsored").waitFor({ state: "hidden" });
    await blocked.locator("a[data-browser-mods-blocked-link]").waitFor();
    await blocked.goto(base + "/newsletter");
    assert.equal(
      await blocked.locator("#image").evaluate((image) => image.naturalWidth),
      12,
    );
    await blocked.getByText("Sponsored").waitFor();
    await blocked.getByRole("link", { name: /Blocked navigation/ }).click();
    await blocked.getByRole("heading", { name: "Site blocked" }).waitFor();
    await blocked.getByText("Blocked for this test.").waitFor();
    const folder = process.env.MODS_ROADMAP_SCREENSHOTS;
    if (folder) {
      await fs.mkdir(folder, { recursive: true });
      await options.screenshot({ path: path.join(folder, "page-rules.png") });
    }
    await options.getByRole("button", { name: "Turn off" }).first().click();
    await options.getByText("Rule turned off.").waitFor();
    await allowed.goto(base + "/news/story");
    assert.equal(
      await allowed.locator("#image").evaluate((image) => image.naturalWidth),
      12,
    );
    const source = await context.newPage();
    await source.goto(base + "/script-picker");
    await source.locator('body[data-optional="loaded"]').waitFor();
    assert.equal(await source.locator('script[src*="optional.js"]').count(), 0);

    await options.goto(
      `chrome-extension://${new URL(worker.url()).host}/options.html#Toolbar%20popup`,
    );
    await options.getByRole("button", { name: "Add an item" }).click();
    await options
      .getByRole("combobox", { name: "Search popup items" })
      .fill("page scripts");
    await options
      .getByRole("option", { name: "Page scripts", exact: true })
      .click();
    await options
      .getByRole("button", { name: "Remove Page scripts" })
      .waitFor();

    const clickPopup = await actionPopup(source, worker);
    await source.bringToFront();
    const [inspector] = await Promise.all([
      context.waitForEvent("page"),
      clickPopup("Page scripts"),
    ]);
    const scripts = inspector.getByRole("region", { name: "Page scripts" });
    const rows = scripts.getByRole("list", { name: "Scripts" });
    const filter = scripts.getByRole("searchbox", { name: "Filter scripts" });
    const inline = rows
      .getByRole("listitem")
      .filter({
        has: inspector.getByRole("button", { name: /^Inline script/ }),
      })
      .first();
    await scripts.getByRole("button", { name: "Next", exact: true }).click();
    assert.ok((await rows.locator(":scope > li").count()) < 12);
    await scripts
      .getByRole("button", { name: "Previous", exact: true })
      .click();
    await scripts.getByRole("button", { name: /^Inline 1$/ }).click();
    const toggle = inline.locator("button[aria-expanded]");
    await toggle.press("Enter");
    await inline.getByText("Source details", { exact: true }).click();
    await inline.getByText(/^SHA-256 [a-f0-9]{64}$/).waitFor();
    await inline
      .getByRole("button", { name: "View source", exact: true })
      .click();
    const sourceDialog = inspector.getByRole("dialog", {
      name: /^Source for Inline script/,
    });
    await sourceDialog.getByLabel("Script source").waitFor();
    assert.match(
      await sourceDialog.getByLabel("Script source").textContent(),
      /document\.createElement\("script"\)/,
    );
    if (folder)
      await inspector.screenshot({
        path: path.join(folder, "script-full-source.png"),
      });
    await inspector.keyboard.press("Escape");
    await sourceDialog.waitFor({ state: "hidden" });
    await inline.getByRole("button", { name: "Show external scripts" }).click();
    await rows
      .getByRole("button", { name: /^Block script/ })
      .first()
      .waitFor();
    assert.equal(
      await rows.getByRole("button", { name: /^Inline script/ }).count(),
      0,
    );
    await scripts.getByRole("button", { name: /^All \d+$/ }).click();
    await toggle.click();

    await options.goto(
      `chrome-extension://${new URL(worker.url()).host}/options.html#AI%20provider`,
    );
    const prefs = options.getByRole("region", { name: "AI provider settings" });
    await options.evaluate(() =>
      chrome.storage.local.set({
        "mods.assistant.serviceTier.personal": "priority",
        "mods.assistant.reasoningEffort.personal": "high",
      }),
    );
    const ai = scripts.locator(".script-ai");
    const aiResults = ai.getByRole("region", { name: "AI Search results" });
    async function exerciseAi(url, api) {
      let toolTurns = 0;
      await context.route(url, async (route) => {
        const payload = route.request().postDataJSON();
        assert.notEqual(
          payload.service_tier,
          "priority",
          "Page Scripts must ignore the assistant service tier override",
        );
        assert.notEqual(
          payload.reasoning?.effort ?? payload.reasoning_effort,
          "high",
          "Page Scripts must use its task reasoning effort",
        );
        const turn = toolTurns++;
        const final = api === "responses" && turn === 3;
        const format =
          api === "responses"
            ? payload.text.format
            : payload.response_format.json_schema;
        assert.equal(
          api === "responses" ? format.type : payload.response_format.type,
          "json_schema",
        );
        assert.equal(format.name, "page_script_search");
        assert.equal(format.strict, true);
        assert.equal(format.schema.additionalProperties, false);
        assert.deepEqual(format.schema.required, ["summary", "matches"]);
        assert.deepEqual(format.schema.properties.matches.items.required, [
          "id",
          "reason",
          "inference",
          "evidence",
        ]);
        if (!final)
          assert.deepEqual(
            payload.tools.map((tool) => tool.name ?? tool.function.name),
            ["search_scripts", "get_script_details", "read_script_excerpt"],
          );
        else {
          assert.equal(payload.tools, undefined);
          assert.match(payload.instructions, /Answer now/);
        }
        const history = api === "chat" ? payload.messages : payload.input;
        if (api === "responses" && (turn === 1 || turn === 2)) {
          await route.fulfill({
            json: {
              status: "completed",
              output: Array.from({ length: 32 }, (_, i) => ({
                type: "function_call",
                call_id: `wide_${turn}_${i}`,
                name: "get_script_details",
                arguments: JSON.stringify({ id: String(100 + i + turn * 32) }),
              })),
            },
          });
          return;
        }
        if (turn === 0) {
          assert.ok(!JSON.stringify(history).includes("script.onload"));
          const requests = [
            ["search_scripts", { query: '"script.onload"', source: true }],
            ["get_script_details", { id: "999" }],
            ["read_script_excerpt", { id: "1", offset: 0, length: 500 }],
          ];
          const calls = requests.map(([name, args], i) => ({
            type: "function_call",
            call_id: "call_" + i,
            name,
            arguments: JSON.stringify(args),
          }));
          await route.fulfill({
            json:
              api === "chat"
                ? {
                    choices: [
                      {
                        finish_reason: "tool_calls",
                        message: {
                          role: "assistant",
                          content: null,
                          tool_calls: calls.map(
                            ({ call_id, name, arguments: args }) => ({
                              type: "function",
                              id: call_id,
                              function: { name, arguments: args },
                            }),
                          ),
                        },
                      },
                    ],
                  }
                : { status: "completed", output: calls },
          });
          return;
        }
        const returned = history
          .filter(
            (item) =>
              item.type === "function_call_output" || item.role === "tool",
          )
          .map((item) => JSON.parse(item.output ?? item.content));
        if (final) {
          assert.equal(returned.length, 67);
          assert.deepEqual(
            returned.slice(-3).map((item) => item.error),
            Array(3).fill(
              "Investigation budget exhausted. Use prior tool results.",
            ),
          );
        }
        assert.match(returned[0].matches[0].match.text, /script.onload/);
        assert.equal(returned[1].error, "Script is outside the scan");
        assert.match(returned[2].match.text, /script.onload/);
        const answer = JSON.stringify({
          summary: "One fixture script uses the load handler.",
          matches: [
            {
              id: "1",
              reason: "Registers the load handler.",
              inference: false,
              evidence: [returned[2].match.evidence, "fabricated"],
            },
            {
              id: "999",
              reason: "Fabricated script",
              inference: false,
              evidence: [],
            },
          ],
        });
        await route.fulfill({
          json:
            api === "chat"
              ? {
                  choices: [
                    {
                      finish_reason: "stop",
                      message: { role: "assistant", content: answer },
                    },
                  ],
                }
              : {
                  status: "completed",
                  output: [
                    {
                      type: "message",
                      content: [{ type: "output_text", text: answer }],
                    },
                  ],
                },
        });
      });
      try {
        await inspector.bringToFront();
        await filter.fill("hidden from local search");
        await ai.locator("summary").click();
        await ai
          .getByLabel("Ask about the scripts on this page")
          .fill("Which script uses the load handler?");
        await ai.getByRole("button", { name: "Search with AI" }).click();
        await aiResults
          .getByText("One fixture script uses the load handler.")
          .waitFor();
        assert.equal(await aiResults.getByRole("listitem").count(), 1);
        if (folder && api === "chat") {
          await inspector.setViewportSize({ width: 390, height: 844 });
          assert.ok(
            await scripts.evaluate(
              (item) => item.scrollWidth <= item.clientWidth,
            ),
          );
          await scripts.screenshot({
            path: path.join(folder, "ai-script-search-narrow.png"),
          });
          await inspector.setViewportSize({ width: 1280, height: 900 });
        }
        const evidence = aiResults.getByRole("button", {
          name: /^View evidence/,
        });
        assert.equal(await evidence.count(), 1);
        await evidence.click();
        await inline
          .locator(".script-source-match code")
          .getByText("script.onload", { exact: false })
          .waitFor();
        assert.equal(await filter.inputValue(), "");
        assert.equal(toolTurns, api === "responses" ? 4 : 2);
        if (api === "responses")
          await aiResults
            .getByText(/Search reached its investigation budget/)
            .waitFor();
      } finally {
        await context.unroute(url);
        await ai.locator("summary").click();
        if ((await toggle.getAttribute("aria-expanded")) === "true")
          await toggle.click();
      }
    }

    async function chooseProvider(name) {
      const provider = prefs.getByRole("combobox", {
        name: "Provider",
        exact: true,
      });
      assert.equal(await provider.getAttribute("data-slot"), "select-trigger");
      await provider.click();
      await options.getByRole("option", { name, exact: true }).click();
    }
    await chooseProvider("OpenAI-compatible provider");
    for (const name of [
      "API format",
      "Task model",
      "Default service tier",
      "Default reasoning effort",
    ]) {
      assert.equal(
        await prefs
          .getByRole("combobox", { name, exact: true })
          .getAttribute("data-slot"),
        "select-trigger",
      );
    }
    const tier = prefs.getByRole("combobox", {
      name: "Default service tier",
      exact: true,
    });
    await tier.press("Enter");
    await options
      .getByRole("option", { name: "Provider default", exact: true })
      .waitFor();
    if (folder)
      await options.screenshot({
        path: path.join(folder, "ai-provider-dropdown.png"),
      });
    await options.keyboard.press("Escape");
    await options.waitForFunction(
      (el) => el === document.activeElement,
      await tier.elementHandle(),
    );
    assert.ok(await tier.evaluate((el) => el === document.activeElement));
    await select(options, "API format", "Chat Completions");
    await prefs.getByLabel("API base URL").fill(base + "/mock/v1");
    await prefs
      .getByLabel("Conversations base URL (optional)")
      .fill(base + "/assistant-only/v1");
    await prefs.getByText("Manage models", { exact: true }).click();
    for (const id of ["fixture-assistant", "fixture-model"]) {
      await prefs.getByLabel("Model ID", { exact: true }).fill(id);
      await prefs
        .getByRole("button", { name: "Add model", exact: true })
        .click();
    }
    await select(options, "Task model", "fixture-model");
    await prefs.getByRole("button", { name: "Save provider" }).click();
    await prefs.getByText("Provider settings saved.").waitFor();
    await scripts.getByRole("link", { name: /^127\.0\.0\.1:\d+$/ }).waitFor();
    await inspector.bringToFront();
    await inline.getByRole("button", { name: "Analyze locally" }).click();
    await inline
      .getByText(
        "No recognized API calls or overrides found by the syntax checks.",
      )
      .waitFor();
    assert.ok(!hits.includes("/mock/v1/chat/completions"));
    await inline.getByRole("button", { name: "Explain with AI" }).click();
    await inline
      .locator(".script-answer")
      .getByText("Loads an optional script and removes the element.", {
        exact: false,
      })
      .waitFor();
    await inline.getByRole("button", { name: "Explain with AI" }).click();
    await inline.getByText("Saved AI explanation", { exact: false }).waitFor();
    assert.equal(
      hits.filter((hit) => hit === "/mock/v1/chat/completions").length,
      1,
    );
    await inline.getByText("Purpose", { exact: true }).waitFor();
    await inline.getByText("Evidence", { exact: true }).waitFor();
    assert.ok(!(await inline.innerText()).includes("**"));
    const layout = await inline.evaluate((row) => ({
      fingerprintWidth: row.querySelector(".script-source p").clientWidth,
      rowHeight: row.clientHeight,
    }));
    assert.ok(layout.fingerprintWidth > 220);
    console.log("Expanded script layout", layout);
    if (folder)
      await scripts.screenshot({
        path: path.join(folder, "script-answer.png"),
      });
    await inspector.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await inline.evaluate((row) => row.scrollWidth <= row.clientWidth),
    );
    if (folder)
      await scripts.screenshot({
        path: path.join(folder, "script-answer-narrow.png"),
      });
    await inspector.setViewportSize({ width: 1280, height: 900 });
    await filter.fill("sidebar settings");
    assert.equal(await rows.locator(":scope > li").count(), 1);
    await filter.clear();
    await scripts.getByRole("button", { name: /^All \d+$/ }).click();
    await scripts
      .getByRole("button", { name: "Search source", exact: true })
      .click();
    await scripts.getByText(/\d+ of \d+ indexed/).waitFor();
    await select(inspector, "Search in", "Source");
    await select(inspector, "Discovery", "Script tag");
    await filter.fill('"script.onload" remove');
    await rows.getByRole("button", { name: /^Inline script/ }).waitFor();
    assert.equal(await rows.locator(":scope > li").count(), 1);
    await scripts.getByRole("button", { name: "Clear filters" }).click();
    await exerciseAi(base + "/mock/v1/chat/completions", "chat");
    await options.bringToFront();
    await select(options, "API format", "Responses");
    await prefs.getByRole("button", { name: "Save provider" }).click();
    await prefs.getByText("Provider settings saved.").waitFor();
    await exerciseAi(base + "/mock/v1/responses", "responses");
    const responseUrl = base + "/mock/v1/responses";
    let compatibilityAttempts = 0;
    await context.route(responseUrl, (route) => {
      const payload = route.request().postDataJSON();
      compatibilityAttempts++;
      if (compatibilityAttempts === 1) {
        assert.equal(payload.text.format.strict, true);
        return route.fulfill({
          status: 422,
          json: { error: { message: "Unsupported schema" } },
        });
      }
      assert.equal(payload.text, undefined);
      if (compatibilityAttempts === 2)
        return route.fulfill({
          json: {
            status: "completed",
            output: [
              {
                type: "function_call",
                call_id: "compatible-lookup",
                name: "get_script_details",
                arguments: '{"id":"1"}',
              },
            ],
          },
        });
      return route.fulfill({
        json: {
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text:
                    "Result follows.\n```json\n" +
                    JSON.stringify({
                      summary: "Found a match through the compatible gateway.",
                      matches: [
                        { id: 1, reason: "The script matches the fixture." },
                        {
                          id: "bad",
                          reason: {},
                          inference: false,
                          evidence: [],
                        },
                      ],
                    }) +
                    "\n```",
                },
              ],
            },
          ],
        },
      });
    });
    await ai.locator("summary").click();
    await ai.getByRole("button", { name: "Search with AI" }).click();
    await aiResults
      .getByText("Found a match through the compatible gateway.")
      .waitFor();
    assert.equal(compatibilityAttempts, 3);
    assert.equal(await aiResults.getByRole("listitem").count(), 1);
    await aiResults
      .getByText(/Inference.*The script matches the fixture/)
      .waitFor();
    await context.unroute(responseUrl);
    await ai.locator("summary").click();
    await context.route(base + "/mock/v1/responses", (route) =>
      route.fulfill({
        status: 400,
        json: { error: { message: "Tools are unsupported in this fixture" } },
      }),
    );
    await ai.locator("summary").click();
    await ai.getByRole("button", { name: "Search with AI" }).click();
    await scripts
      .getByRole("alert")
      .filter({
        hasText: "requires a model and endpoint with function calling",
      })
      .waitFor();
    await scripts
      .getByRole("alert")
      .filter({ hasText: /HTTP 400/ })
      .waitFor();
    await context.unroute(base + "/mock/v1/responses");
    async function checkSearchDiagnostic(finalText, detail, issuePath) {
      const url = base + "/mock/v1/responses";
      await context.route(url, (route) =>
        route.fulfill({
          json: {
            status: "completed",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: finalText }],
              },
            ],
          },
        }),
      );
      try {
        await ai.getByRole("button", { name: "Search with AI" }).click();
        const alert = scripts.getByRole("alert").filter({ hasText: detail });
        await alert.waitFor();
        assert.match(await alert.innerText(), /Responses/);
        assert.doesNotMatch(await alert.innerText(), /private fixture payload/);
        if (issuePath) assert.match(await alert.innerText(), issuePath);
        if (folder && issuePath)
          await alert.screenshot({
            path: path.join(folder, "ai-script-search-diagnostic.png"),
          });
      } finally {
        await context.unroute(url);
      }
    }
    await checkSearchDiagnostic(
      '{"summary": "private fixture payload",',
      /contained malformed JSON/,
    );
    await checkSearchDiagnostic(
      '{"summary":"private fixture payload","matches":[{"id":"1","reason":"detail","inference":"unknown","evidence":[]}]}',
      /wrong format/,
      /matches\.0\.inference/,
    );
    let finishPendingAi;
    const pendingAi = new Promise((resolve) => {
      finishPendingAi = resolve;
    });
    await context.route(base + "/mock/v1/responses", async (route) => {
      await pendingAi;
      await route.abort().catch(() => {});
    });
    await ai.getByRole("button", { name: "Search with AI" }).click();
    await scripts.getByRole("button", { name: "Cancel search" }).click();
    finishPendingAi();
    await scripts.getByText("Search cancelled.", { exact: false }).waitFor();
    await context.unroute(base + "/mock/v1/responses");
    await ai.locator("summary").click();

    await toggle.click();
    let openaiCalls = 0;
    let finishCanceledRequest;
    let waitForCancel = false;
    const mockOpenAI = "https://api.openai.com/v1/responses";
    await context.route(mockOpenAI, async (route) => {
      openaiCalls++;
      assert.equal(
        route.request().headers().authorization,
        "Bearer fixture-openai-key",
      );
      const body = route.request().postDataJSON();
      assert.equal(body.model, "gpt-6.2-sol");
      assert.equal(body.reasoning.effort, "low");
      assert.equal(body.service_tier, "default");
      assert.equal(body.store, false);
      if (body.input.startsWith("inline"))
        assert.match(body.input, /script.onload/);
      else assert.match(body.input, /^external JavaScript/);
      if (body.input.includes("dataset.optional")) {
        if (waitForCancel) {
          await new Promise((resolve) => {
            finishCanceledRequest = resolve;
          });
          await route.abort().catch(() => {});
          return;
        }
        await route.fulfill({
          status: 429,
          json: { error: { message: "Fixture quota limit" } },
        });
        return;
      }
      await route.fulfill({
        json: {
          status: "completed",
          object: "response",
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: "Official-provider fixture explanation.",
                },
              ],
            },
          ],
        },
      });
    });
    await chooseProvider("OpenAI");
    await prefs.getByRole("button", { name: "Save provider" }).click();
    await prefs
      .getByText("No key saved for api.openai.com.", { exact: true })
      .waitFor();
    await prefs
      .getByLabel("API key", { exact: true })
      .fill("fixture-openai-key");
    await prefs.getByRole("button", { name: "Save API key" }).click();
    await prefs.getByText("API key saved.", { exact: true }).waitFor();
    await scripts
      .getByTitle("AI provider settings")
      .filter({ hasText: "api.openai.com" })
      .waitFor();
    await inspector.bringToFront();
    await inline.getByRole("button", { name: "Explain with AI" }).click();
    await inline
      .locator(".script-answer")
      .getByText("Official-provider fixture explanation.", { exact: false })
      .waitFor()
      .catch(async (error) => {
        console.error({ openaiCalls, row: await inline.innerText() });
        throw error;
      });
    assert.equal(openaiCalls, 1);
    const allCount = Number(
      (
        await scripts.getByRole("button", { name: /^All \d+$/ }).innerText()
      ).match(/\d+/)[0],
    );
    await scripts
      .getByRole("searchbox", { name: "Filter scripts" })
      .fill("no matching fixture");
    await scripts
      .getByRole("button", { name: "Explain all", exact: true })
      .click();
    const review = inspector.getByRole("dialog", {
      name: "Review script analysis",
    });
    await review
      .getByText(`up to ${allCount} AI requests`, { exact: false })
      .waitFor();
    await review.getByRole("button", { name: "Explain with AI" }).click();
    await scripts
      .getByText(`${allCount - 1} explained · 1 failed`, {
        exact: true,
      })
      .waitFor();
    await scripts
      .getByRole("searchbox", { name: "Filter scripts" })
      .fill("optional.js");
    await rows
      .locator("button[aria-expanded=false]")
      .filter({ hasText: "optional.js" })
      .click();
    await scripts
      .getByRole("alert")
      .filter({ hasText: "reached its rate or quota limit" })
      .waitFor();
    assert.ok(openaiCalls > 1);
    waitForCancel = true;
    await scripts
      .getByRole("list", { name: "Scripts" })
      .getByRole("button", { name: "Explain with AI" })
      .click();
    const deadline = Date.now() + 5000;
    while (!finishCanceledRequest && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(finishCanceledRequest);
    await scripts.getByRole("button", { name: "Cancel analysis" }).click();
    finishCanceledRequest();
    await scripts
      .getByText("Script analysis stopped.", { exact: true })
      .waitFor();
    await scripts.getByRole("searchbox", { name: "Filter scripts" }).clear();
    await context.unroute(mockOpenAI);
    await exerciseAi(mockOpenAI, "responses");
    assert.equal(
      await inline.getByText("script.onload", { exact: false }).count(),
      0,
    );
    if (folder)
      await inline.screenshot({
        path: path.join(folder, "inline-scripts.png"),
      });
    for (const script of ["module-chunk", "preloaded.mjs"]) {
      await filter.fill(script);
      await rows.locator("button[aria-expanded]").click();
      await scripts
        .getByRole("button", { name: `Block ${base}/${script}`, exact: true })
        .waitFor();
    }
    const origin = `http://localhost:${server.address().port}`;
    const optionalUrl = origin + "/optional.js?build=5";
    await filter.fill(optionalUrl);
    const externalSource = rows.getByRole("listitem").first();
    await externalSource.getByRole("button", { name: /^optional\.js/ }).click();
    assert.equal(
      await externalSource
        .getByRole("link", { name: "Open script URL" })
        .getAttribute("href"),
      optionalUrl,
    );
    await externalSource
      .getByRole("button", { name: "View source", exact: true })
      .click();
    const externalDialog = inspector.getByRole("dialog", {
      name: /^Source for optional\.js/,
    });
    await externalDialog
      .getByText('document.body.dataset.optional = "loaded"', { exact: true })
      .waitFor();
    await externalDialog
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await externalSource.getByRole("button", { name: /^optional\.js/ }).click();
    assert.equal(
      await externalSource
        .locator("button[aria-expanded]")
        .getAttribute("aria-expanded"),
      "false",
    );
    const blockAction = externalSource.getByRole("button", {
      name: "Block script optional.js",
    });
    await blockAction.waitFor();
    if (folder) {
      await inspector.setViewportSize({ width: 390, height: 844 });
      assert.ok(
        await externalSource.evaluate(
          (row) => row.scrollWidth <= row.clientWidth,
        ),
      );
      await externalSource.screenshot({
        path: path.join(folder, "external-script-block-action.png"),
      });
      await inspector.setViewportSize({ width: 1280, height: 900 });
    }
    await blockAction.click();
    const draft = inspector.getByRole("form", {
      name: "Page rule",
      exact: true,
    });
    await draft.getByLabel("Resource URL", { exact: true }).waitFor();
    assert.equal(
      await draft.getByLabel("Resource URL", { exact: true }).inputValue(),
      optionalUrl,
    );
    assert.equal(
      await draft.getByLabel("Matching domain", { exact: true }).inputValue(),
      "127.0.0.1",
    );
    assert.equal(
      await draft
        .getByLabel("Rule name", { exact: true })
        .evaluate((element) => element === document.activeElement),
      true,
    );
    if (folder)
      await inspector.screenshot({
        path: path.join(folder, "script-block-scope.png"),
      });
    await draft.getByRole("button", { name: "Cancel", exact: true }).click();
    await inspector.getByText("Manage page rules", { exact: true }).click();
    await filter.fill(origin + "/script.js");
    await rows.locator("button[aria-expanded]").click();
    await scripts
      .getByRole("button", { name: `Blocked ${origin}/script.js` })
      .waitFor();
    await filter.clear();
    if (folder)
      await inspector.screenshot({
        path: path.join(folder, "page-scripts.png"),
      });
    await inspector.setViewportSize({ width: 390, height: 844 });
    await filter.fill("optional.js?build=5");
    assert.equal(await rows.locator(":scope > li").count(), 1);
    await rows.locator("button[aria-expanded]").press("Enter");
    const block = scripts.getByRole("button", {
      name: `Block ${optionalUrl}`,
      exact: true,
    });
    await rows.getByText("Source details", { exact: true }).press("Tab");
    assert(await block.evaluate((button) => button === document.activeElement));
    await block.press("Enter");
    await scripts
      .getByText("Blocked optional.js. Reload the tab to apply.")
      .waitFor();
    assert(
      await scripts
        .getByRole("button", { name: `Blocked ${optionalUrl}` })
        .isDisabled(),
    );
    assert.equal(
      await source.locator("body").getAttribute("data-optional"),
      "loaded",
    );
    assert(await rows.evaluate((list) => list.scrollWidth <= list.clientWidth));
    if (folder)
      await inspector.screenshot({
        path: path.join(folder, "page-scripts-narrow.png"),
      });

    await filter.fill("module-chunk");
    await rows.locator("button[aria-expanded]").click();
    await scripts
      .getByRole("button", { name: `Block ${base}/module-chunk`, exact: true })
      .click();
    await scripts
      .getByText("Blocked module-chunk. Reload the tab to apply.")
      .waitFor();
    const moduleHits = hits.filter((url) => url === "/module-chunk").length;
    assert.ok(moduleHits > 0);
    await filter.fill("optional.js?build=5");

    const beforeReload = hits.filter(
      (url) => url === "/optional.js?build=5",
    ).length;
    const reloaded = source.waitForEvent("load");
    await scripts.getByRole("button", { name: "Reload tab" }).click();
    await reloaded;
    const staleRow = scripts
      .getByRole("list", { name: "Scripts" })
      .locator(":scope > li")
      .first();
    await staleRow.locator("button[aria-expanded=false]").click();
    await staleRow.getByRole("button", { name: "Analyze locally" }).click();
    await staleRow.getByRole("alert").waitFor();
    assert.equal(
      hits.filter((url) => url === "/module-chunk").length,
      moduleHits,
    );
    assert.equal(
      hits.filter((url) => url === "/optional.js?build=5").length,
      beforeReload,
    );
    assert.equal(
      await source.locator("body").getAttribute("data-optional"),
      null,
    );
    assert.equal(
      await source.locator("body").getAttribute("data-keep"),
      "loaded",
    );
    await allowed.goto(origin + "/script-picker");
    await allowed.locator('body[data-optional="loaded"]').waitFor();

    await inspector.getByText("Manage page rules", { exact: true }).click();
    const rule = inspector
      .locator(".custom-row")
      .filter({ hasText: "Block an external script · 127.0.0.1" })
      .filter({ hasText: "optional.js" });
    await rule.getByRole("button", { name: "Turn off" }).click();
    await inspector.getByText("Rule turned off.").waitFor();
    await block.click();
    await scripts
      .getByText("Blocked optional.js. Reload the tab to apply.")
      .waitFor();
    assert.equal(await rule.count(), 1);
    await rule.getByRole("button", { name: "Turn off" }).click();
    await source.goto(base + "/script-picker?changed");
    await source.locator('body[data-optional="loaded"]').waitFor();
    await block.click();
    await scripts
      .getByRole("alert")
      .filter({ hasText: "The original tab changed or closed" })
      .waitFor();
    await rule.getByRole("button", { name: "Turn on" }).waitFor();
    await source.goto(base + "/script-picker");
    await inspector
      .getByRole("button", { name: "Pick an element to darken" })
      .click();
    await source
      .getByText("Click a panel to preview dark colors.", { exact: false })
      .waitFor();
    await source.locator(".ad").click();
    assert.equal(
      await source
        .locator(".ad")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgb(23, 27, 35)",
    );
    if (folder)
      await source.screenshot({
        path: path.join(folder, "dark-element-preview.png"),
      });
    await source.getByRole("button", { name: "Use this element" }).click();
    await inspector
      .getByRole("button", { name: "Save rule", exact: true })
      .click();
    await inspector.getByText("Page rule saved.").waitFor();
    await source.reload();
    await source.waitForFunction(
      () =>
        getComputedStyle(document.querySelector(".ad")).backgroundColor ===
        "rgb(23, 27, 35)",
    );
    await inspector
      .getByRole("button", { name: "Add rule", exact: true })
      .click();
    await select(inspector, "Rule action", "Protect a shortcut");
    await inspector.getByLabel("Rule name").fill("Keep Ctrl+Shift+K");
    await select(inspector, "Page rule match type", "Domain");
    await inspector.getByLabel("Matching domain").fill("127.0.0.1");
    await inspector.getByLabel("Key combination").fill("Ctrl+Shift+K");
    await inspector
      .getByRole("button", { name: "Save rule", exact: true })
      .click();
    await inspector.getByText("Page rule saved.").waitFor();
    await source.goto(base + "/shortcut-protection");
    await source.evaluate(() => {
      const input = document.createElement("input");
      document.body.append(input);
      input.focus();
    });
    await source.keyboard.press("Control+Shift+K");
    assert.equal(
      await source.locator("body").getAttribute("data-intercepted"),
      null,
    );
    await source.keyboard.press("Control+Shift+L");
    assert.equal(
      await source.locator("body").getAttribute("data-intercepted"),
      "l",
    );
    await options.reload();
    await options.bringToFront();
    await chooseProvider("OpenAI-compatible provider");
    const taskModel = prefs.getByRole("combobox", {
      name: "Task model",
      exact: true,
    });
    assert.equal((await taskModel.innerText()).trim(), "fixture-model");
    await taskModel.click();
    await options
      .getByRole("option", { name: "fixture-assistant", exact: true })
      .waitFor();
    await options.keyboard.press("Escape");
    if (folder)
      await options.screenshot({
        path: path.join(folder, "ai-provider-models.png"),
      });
    await source.bringToFront();
    await source.keyboard.type("normal");
    assert.equal(await source.locator("input").inputValue(), "normal");
    console.log(
      "Page rules preserve exceptions and existing CSP. The toolbar lists external scripts and blocks one exact URL on the selected site after reload.",
    );
  } finally {
    await context?.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporary, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
