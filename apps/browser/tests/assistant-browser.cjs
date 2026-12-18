const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { actionPopup } = require("./action-popup.cjs");

async function until(attempt, label) {
  const end = Date.now() + 12000;
  let result;
  do {
    result = await attempt();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 75));
  } while (Date.now() < end);
  throw Error(label);
}

const call = (id, name, args, program = false) => ({
  id: "fc_" + id,
  type: "function_call",
  call_id: id,
  status: "completed",
  name,
  arguments: JSON.stringify(args),
  ...(program
    ? { caller: { type: "program", caller_id: "prog_fixture" } }
    : {}),
});
const program = {
  id: "pg_fixture",
  type: "program",
  call_id: "prog_fixture",
  code: "text(await tools.browser_list_tabs({query:null,offset:null}));",
  fingerprint: "fixture",
};
const programOutput = {
  id: "po_fixture",
  type: "program_output",
  call_id: "prog_fixture",
  status: "completed",
  result: '{"ok":true}',
};
const message = (id, text) => ({
  id: "msg_" + id,
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text, annotations: [] }],
});

async function fixture() {
  const chats = new Map();
  const evidence = [];
  const faults = [];
  const gatewayRequests = [];
  const requestedTiers = [];
  const firstReply = Promise.withResolvers();
  let heldFirstReply = false;
  const responseCopies = new Set();
  const compatibility = {
    unavailable: false,
    conversationCalls: 0,
    localInputs: [],
  };
  let number = 0;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname.startsWith("/conversation-gateway/")) {
        gatewayRequests.push({ path: url.pathname, method: req.method });
        assert.equal(req.headers.authorization, "Bearer fixture-gateway-key");
        url.pathname = url.pathname.slice("/conversation-gateway".length);
      }
      res.setHeader("Cache-Control", "no-store");
      const json = (data, status = 200) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (url.pathname === "/v1/audio/transcriptions") {
        const body = await new Response(new Blob(await Array.fromAsync(req)), {
          headers: { "Content-Type": req.headers["content-type"] },
        }).formData();
        assert.equal(body.get("model"), "gpt-transcribe");
        assert(body.get("file").size > 0);
        return json({ text: "Read this page with Codex" });
      }
      if (!url.pathname.startsWith("/v1/")) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        const point = url.pathname === "/south" ? "South" : "North";
        return res.end(
          `<!doctype html><title>${point} inventory</title><h1>${point} inventory</h1><table><tr><th>Region</th><th>Units</th></tr><tr><td>${point}</td><td>${point === "South" ? 19 : 12}</td></tr></table>
            <aside id="promo">Newsletter promotion<script>document.documentElement.dataset.inlineRan = "yes"; /* password = "fixtureSecretOnly" */</script></aside>
            ${url.searchParams.has("variant") ? `<style>table { border-spacing: 4px }</style><script type="application/json">{"value":"data_only_marker"}</script><script>/* ${" ".repeat(256_100)}large_script_marker */</script><script>window.captureFixtureResource = () => fetch("/capture-probe?fixture=discard-this-query");</script>` : ""}
            <aside id="account-alert" role="alert">Newsletter account alert</aside>`,
        );
      }
      if (url.pathname === "/v1/conversations" && req.method === "POST") {
        compatibility.conversationCalls++;
        if (compatibility.unavailable)
          return json({ error: { message: "Missing route" } }, 404);
        const id = "conv_" + ++number;
        chats.set(id, { id, items: [], step: 0 });
        return json({
          id,
          object: "conversation",
          created_at: 1,
          metadata: {},
        });
      }
      if (
        req.method === "DELETE" &&
        url.pathname.startsWith("/v1/responses/")
      ) {
        const id = url.pathname.split("/").at(-1);
        assert(
          responseCopies.delete(id),
          "Only a created response can be deleted",
        );
        return json({ id, object: "response", deleted: true });
      }
      const [, id, item] =
        url.pathname.match(
          /^\/v1\/conversations\/([^/]+)(?:\/items(?:\/([^/]+))?)?$/,
        ) ?? [];
      if (id) {
        const chat = chats.get(id);
        if (!chat) return json({ error: { message: "Missing chat" } }, 404);
        if (url.pathname.includes("/items")) {
          if (req.method === "DELETE") {
            chat.items = chat.items.filter((entry) => entry.id !== item);
            return json({ id, object: "conversation" });
          }
          const ordered =
            url.searchParams.get("order") === "desc"
              ? [...chat.items].reverse()
              : chat.items;
          return json({
            object: "list",
            data: ordered,
            first_id: ordered[0]?.id,
            last_id: ordered.at(-1)?.id,
            has_more: false,
          });
        }
        assert.equal(chat.items.length, 0);
        chats.delete(id);
        return json({ id, object: "conversation.deleted", deleted: true });
      }
      assert.equal(url.pathname, "/v1/responses");
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      const payload = JSON.parse(Buffer.concat(parts).toString());
      if (
        process.env.BROWSER_MODS_TOOL_REPORT &&
        payload.tools?.some((entry) => entry.name === "page_reload_with_rules")
      ) {
        const words = (text) =>
          (text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? []).length;
        const tools = payload.tools;
        const functions = tools.filter((entry) => entry.type === "function");
        const report = {
          tools: tools.length,
          functionTools: functions.length,
          descriptionWords: tools.reduce(
            (count, tool) => count + words(tool.description ?? ""),
            0,
          ),
          definitionWords: tools.reduce((count, tool) => {
            const { description: _description, ...definition } = tool;
            return count + words(JSON.stringify(definition));
          }, 0),
        };
        await fs.writeFile(
          process.env.BROWSER_MODS_TOOL_REPORT +
            (tools.length > functions.length ? ".hosted.json" : ".direct.json"),
          JSON.stringify(report, null, 2) + "\n",
        );
      }
      const chat =
        chats.get(payload.conversation) ??
        (!payload.conversation && compatibility.unavailable
          ? { items: [], step: 0 }
          : undefined);
      assert(
        chat,
        "Responses must be tied to a conversation unless the fallback is active",
      );
      if (!payload.conversation) {
        compatibility.localInputs.push(payload.input);
        assert(
          !payload.tools?.some(
            (tool) => tool.type === "programmatic_tool_calling",
          ),
        );
      }
      assert.equal(
        payload.store,
        Boolean(payload.conversation),
        "OpenAI saves items to the conversation only for stored responses",
      );
      const input =
        typeof payload.input === "string"
          ? [{ role: "user", content: payload.input }]
          : (payload.input ?? []);
      const user = input.find((entry) => entry.role === "user");
      if (user) {
        const prompt =
          typeof user.content === "string"
            ? user.content
            : user.content.map((part) => part.text).join("");
        chat.items.push({
          id: "msg_user_" + chat.items.length,
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: prompt }],
        });
        chat.topic = prompt;
        chat.step = 0;
      }
      const responsive = [];
      requestedTiers.push({
        topic: chat.topic,
        tier: payload.service_tier,
        model: payload.model,
        effort: payload.reasoning?.effort,
      });
      if (
        chat.topic?.includes("compatibility test") ||
        chat.topic?.includes("browser_mods_probe")
      ) {
        if (chat.step === 0) {
          assert(
            payload.tools.some(
              (entry) => entry.type === "programmatic_tool_calling",
            ),
          );
          responsive.push(
            program,
            call("probe", "browser_mods_probe", {}, true),
          );
        } else {
          const result = input.find((entry) => entry.call_id === "probe");
          assert.equal(result.caller.caller_id, "prog_fixture");
          assert.deepEqual(JSON.parse(result.output), { number: 17 });
          responsive.push(programOutput, message("probe", "17"));
        }
      } else if (chat.topic === "Use the catalog then send the note") {
        const results = input.filter(
          (item) => item.type === "function_call_output",
        );
        const data = (id) => {
          const output = JSON.parse(
            results.find((r) => r.call_id === id).output,
          );
          assert(output.ok, output.error);
          return output.data;
        };
        if (!chat.step) {
          responsive.push(
            call("findButtons", "page_elements", {
              tab: "current",
              category: "buttons",
              offset: null,
              query: null,
            }),
          );
          for (let index = 0; index < 10; index++)
            responsive.push(
              call("headings" + index, "page_elements", {
                tab: "current",
                category: "headings",
                offset: null,
                query: null,
              }),
            );
        } else if (chat.step === 1) {
          const { items } = data("findButtons");
          chat.send = items.find((i) => i.label === "Send").ref;
          responsive.push(
            call("lookup", "page_submit_search", {
              tab: "current",
              ref: items.find((i) => i.label === "Search").ref,
            }),
          );
        } else if (chat.step === 2) {
          assert.equal(data("lookup").submitted, true);
          responsive.push(
            call("send", "page_click_button", {
              tab: "current",
              ref: chat.send,
            }),
          );
        } else {
          assert.equal(data("send").submitted, true);
          responsive.push(message("sent", "The test send was requested once."));
        }
      } else if (chat.topic === "Visual lookup") {
        if (!chat.step)
          responsive.push(
            call("visualLookup", "page_screenshot", {
              tab: "current",
              crop: { left: 0, top: 0, right: 500, bottom: 500 },
            }),
          );
        else {
          const output = input.find(
            (item) => item.call_id === "visualLookup",
          ).output;
          assert(Array.isArray(output), String(output).slice(0, 160));
          assert(
            output.some(
              (item) =>
                item.type === "input_image" &&
                item.image_url.startsWith("data:image/jpeg;base64,"),
            ),
          );
          responsive.push(message("visual", "Image received."));
        }
      } else if (chat.topic === "History tool probe") {
        assert.match(payload.instructions, /Fixture custom prompt/);
        assert(!payload.tools.some((t) => t.name === "browser_focus_tab"));
        const tool = payload.tools.find((t) => t.name === "history_search");
        assert(tool);
        for (const entry of payload.tools.filter((t) => t.type === "function"))
          assert.deepEqual(
            entry,
            compatibility.definitions[entry.name],
            entry.name,
          );
        if (chat.step === 0)
          responsive.push(
            call("visited", "history_search", {
              query: "fixture.invalid",
              limit: 5,
              start: null,
              end: null,
            }),
          );
        else {
          const result = JSON.parse(
            input.find((i) => i.call_id === "visited").output,
          );
          assert.equal(result.data[0].url, "https://fixture.invalid/example");
          responsive.push(message("visited", "Found fixture visit."));
        }
      } else if (chat.topic === "Inspect the previous page's live HTML") {
        if (chat.step === 0) {
          assert.match(
            payload.instructions,
            /protected Chrome or extension page/,
          );
          assert.match(payload.instructions, /tab=previous/);
          responsive.push(
            call("dom", "page_dom", {
              tab: "previous",
              selector: "table",
              ref: null,
            }),
          );
        } else if (chat.step === 1) {
          const dom = JSON.parse(
            input.find((entry) => entry.call_id === "dom").output,
          );
          assert.equal(dom.ok, true, JSON.stringify(dom));
          assert.equal(dom.data.elements[0].openingTag, "<table>");
          responsive.push(
            call("styles", "page_styles", {
              tab: "previous",
              ref: dom.data.ref,
            }),
            call("scripts", "page_scripts", { tab: "previous", offset: null }),
            call("resources", "page_resources", {
              tab: "previous",
              offset: null,
            }),
          );
        } else if (chat.step === 2) {
          const result = (id) =>
            JSON.parse(input.find((entry) => entry.call_id === id).output);
          assert.equal(result("styles").data.computed.display, "table");
          assert(
            result("scripts").data.items.some(
              (script) => script.kind === "inline",
            ),
          );
          assert(result("resources").data.document);
          responsive.push(
            call("matches", "page_find_inline_scripts", {
              tab: "previous",
              query: "inlineRan",
              cursor: null,
            }),
            call("data", "page_find_inline_scripts", {
              tab: "previous",
              query: "data_only_marker",
              cursor: null,
            }),
            call("large", "page_find_inline_scripts", {
              tab: "previous",
              query: "large_script_marker",
              cursor: null,
            }),
            call("sheet", "page_stylesheets", {
              tab: "previous",
              offset: null,
            }),
            call("doc", "page_document", { tab: "previous" }),
          );
        } else if (chat.step === 3) {
          const result = (id) =>
            JSON.parse(input.find((entry) => entry.call_id === id).output).data;
          const [hit] = result("matches").hits;
          assert.match(hit.excerpt, /inlineRan/);
          assert(!hit.excerpt.includes("fixtureSecretOnly"));
          assert.equal(result("data").hits.length, 0);
          assert.equal(result("large").hits.length, 0);
          assert(result("large").next.offset > 0);
          assert(result("sheet").items.some((item) => item.kind === "inline"));
          assert.equal(result("doc").title, "North inventory");
          responsive.push(
            call("source", "page_read_inline_script", {
              tab: "previous",
              ref: hit.sourceRef,
              offset: null,
            }),
            call("continued", "page_find_inline_scripts", {
              tab: "previous",
              query: "large_script_marker",
              cursor: result("large").next,
            }),
            call("no-match", "page_find_inline_scripts", {
              tab: "previous",
              query: "data_only_marker",
              cursor: result("data").next,
            }),
          );
        } else if (chat.step === 4) {
          const result = (id) =>
            JSON.parse(input.find((entry) => entry.call_id === id).output).data;
          assert.match(
            result("source").source,
            /document.documentElement.dataset.inlineRan/,
          );
          assert(!result("source").source.includes("fixtureSecretOnly"));
          assert.match(result("source").sha256, /^[a-f0-9]{64}$/);
          assert.equal(
            result("source").totalCharacters,
            result("source").source.length,
          );
          const [largeHit] = result("continued").hits;
          assert.match(largeHit.excerpt, /large_script_marker/);
          assert.deepEqual(result("no-match").hits, []);
          assert.equal(result("no-match").next, null);
          responsive.push(
            call("large-source", "page_read_inline_script", {
              tab: "previous",
              ref: largeHit.sourceRef,
              offset: null,
            }),
          );
        } else {
          const source = JSON.parse(
            input.find((entry) => entry.call_id === "large-source").output,
          ).data;
          assert.equal(source.source.length, 1800);
          assert.equal(source.next, 1800);
          responsive.push(
            message("inspection", "Inspected the previous tab in place."),
          );
        }
      } else if (chat.topic === "Remove the fixture inline script") {
        if (chat.step === 0) {
          assert(
            payload.tools.some(
              (entry) => entry.name === "page_remove_inline_script",
            ),
          );
          responsive.push(
            call("find", "page_find_inline_scripts", {
              tab: "current",
              query: "inlineRan",
              cursor: null,
            }),
          );
        } else if (chat.step === 1) {
          const found = JSON.parse(
            input.find((entry) => entry.call_id === "find").output,
          );
          assert.equal(found.data.hits.length, 1);
          responsive.push(
            call("remove", "page_remove_inline_script", {
              tab: "current",
              ref: found.data.hits[0].sourceRef,
              scope: "page",
              text: 'document.documentElement.dataset.inlineRan = "yes";',
              reloadOnly: false,
            }),
          );
        } else {
          const result = JSON.parse(
            input.find((entry) => entry.call_id === "remove").output,
          );
          assert.equal(result.ok, true, JSON.stringify(result));
          assert.equal(result.data.debuggerReady, true);
          assert(!JSON.stringify(result).includes("fixtureSecretOnly"));
          responsive.push(message("remove", "Inline script rule saved."));
        }
      } else if (chat.topic === "Create a disabled fixture rewrite") {
        if (chat.step === 0) {
          responsive.push(
            call("create", "page_change_rewrite_rule", {
              id: null,
              operation: "create",
              edit: {
                name: "Fixture only",
                source: `http://localhost:${server.address().port}/north`,
                scope: "exact",
                subdomains: null,
                exceptions: null,
                text: "fixture only",
                enabled: false,
                reloadOnly: true,
              },
            }),
          );
        } else {
          const result = JSON.parse(
            input.find((entry) => entry.call_id === "create").output,
          );
          assert.equal(result.ok, true, JSON.stringify(result));
          assert.equal(result.data.operation, "create");
          responsive.push(message("create", "Disabled fixture rule saved."));
        }
      } else if (chat.topic === "Switch the fixture rewrite to on demand") {
        if (chat.step === 0)
          responsive.push(
            call("list", "page_list_rewrite_rules", { offset: null }),
          );
        else if (chat.step === 1) {
          const result = JSON.parse(
            input.find((entry) => entry.call_id === "list").output,
          );
          const [rule] = result.data.rules;
          assert.equal(rule.reloadOnly, false);
          assert.equal(rule.detail, undefined);
          responsive.push(
            call("change", "page_change_rewrite_rule", {
              id: rule.id,
              operation: "update",
              edit: {
                name: null,
                source: null,
                scope: null,
                subdomains: null,
                exceptions: null,
                text: null,
                enabled: null,
                reloadOnly: true,
              },
            }),
          );
        } else {
          const result = JSON.parse(
            input.find((entry) => entry.call_id === "change").output,
          );
          assert.equal(result.ok, true, JSON.stringify(result));
          responsive.push(message("change", "On-demand mode saved."));
        }
      } else if (chat.topic === "Reload the fixture with rules") {
        if (chat.step === 0)
          responsive.push(
            call("reload", "page_reload_with_rules", { tab: "current" }),
          );
        else if (chat.step === 1) {
          const result = JSON.parse(
            input.find((entry) => entry.call_id === "reload").output,
          );
          assert.equal(result.ok, true, JSON.stringify(result));
          responsive.push(
            call("verify-reload", "page_find_inline_scripts", {
              tab: "current",
              query: "inlineRan",
              cursor: null,
            }),
          );
        } else {
          const result = JSON.parse(
            input.find((entry) => entry.call_id === "verify-reload").output,
          );
          assert.equal(result.ok, true, JSON.stringify(result));
          assert.equal(result.data.hits.length, 0);
          responsive.push(message("reload", "Reload with rules requested."));
        }
      } else if (chat.topic === "Check the fixture rewrite") {
        if (chat.step === 0)
          responsive.push(
            call("status", "page_document_rewrite_status", { tab: "current" }),
          );
        else {
          const result = JSON.parse(
            input.find((entry) => entry.call_id === "status").output,
          );
          assert.equal(result.data.ready, true);
          assert.match(result.data.outcome, /rewritten before parsing/);
          responsive.push(message("status", "Rewrite verified."));
        }
      } else if (chat.topic === "Change this fixture using DevTools") {
        if (chat.step === 0) {
          responsive.push(
            call("write", "page_devtools_command", {
              tab: "current",
              method: "Runtime.evaluate",
              parameters: JSON.stringify({
                expression: "document.title = 'Updated fixture'",
                returnByValue: true,
              }),
            }),
          );
        } else {
          const result = JSON.parse(
            input.find((entry) => entry.call_id === "write").output,
          );
          assert.equal(result.ok, true, JSON.stringify(result));
          responsive.push(message("write", "DevTools change applied."));
        }
      } else if (chat.topic === "Use DevTools to observe request initiators") {
        if (chat.step === 0) {
          assert.match(payload.instructions, /page_devtools_inspect/);
          responsive.push(
            call("capture", "page_devtools_inspect", {
              tab: "current",
              capture: "network",
            }),
          );
        } else {
          const output = input.find((entry) => entry.call_id === "capture");
          const result = JSON.parse(output.output);
          assert.equal(result.ok, true, JSON.stringify(result));
          assert(result.data.contexts.some(({ world }) => world === "default"));
          assert(
            result.data.parsedScripts.some(
              ({ sha256, characters }) =>
                /^[a-f0-9]{64}$/.test(sha256) && characters > 0,
            ),
          );
          assert(
            result.data.requests.some(
              ({ initiator, status, location }) =>
                initiator === "script" && status === 200 && location,
            ),
          );
          assert(!output.output.includes("discard-this-query"));
          assert(!output.output.includes("/capture-probe"));
          responsive.push(
            message("cdp", "Observed a script-initiated request."),
          );
        }
      } else if (chat.topic?.startsWith("Compare both windows")) {
        const hosted = !chat.topic.endsWith("directly");
        if (chat.step === 0) {
          assert.match(payload.instructions, /Access mode is All tabs/);
          assert.match(payload.instructions, /tab=current immediately/);
          const changeSchema = payload.tools.find(
            (entry) => entry.name === "mods_set_common_setting",
          ).parameters.properties.change;
          assert.equal(changeSchema.oneOf, undefined);
          assert.equal(changeSchema.anyOf.length, 6);
          assert(
            payload.tools.some(
              (entry) => entry.type === "programmatic_tool_calling",
            ),
          );
          assert(
            payload.tools
              .find((entry) => entry.name === "page_elements")
              .allowed_callers.includes("programmatic"),
          );
          assert.deepEqual(
            payload.tools.find((entry) => entry.name === "mods_popup_width")
              .allowed_callers,
            ["direct"],
          );
          if (hosted) responsive.push(program);
          responsive.push(
            call(
              "tabs",
              "browser_list_tabs",
              { query: "inventory", offset: null },
              hosted,
            ),
          );
        } else if (chat.step === 1) {
          const result = input.find((entry) => entry.call_id === "tabs");
          assert.equal(
            result.caller?.caller_id,
            hosted ? "prog_fixture" : undefined,
          );
          const { items } = JSON.parse(result.output).data;
          assert.equal(items.length, 2);
          assert.notEqual(items[0].window, items[1].window);
          responsive.push(
            ...items.map((tab, i) =>
              call(
                "find" + i,
                "page_elements",
                { tab: tab.tab, category: "tables", query: null, offset: null },
                hosted,
              ),
            ),
          );
          chat.tabRefs = items.map((item) => item.tab);
        } else if (chat.step === 2) {
          responsive.push(
            ...input
              .filter((entry) => entry.type === "function_call_output")
              .map((entry, index) => {
                const { items } = JSON.parse(entry.output).data;
                return call(
                  "read" + index,
                  "page_table_rows",
                  {
                    tab: chat.tabRefs[Number(entry.call_id.slice(-1))],
                    ref: items[0].ref,
                    offset: null,
                  },
                  hosted,
                );
              }),
          );
        } else {
          const found = input
            .filter((entry) => entry.type === "function_call_output")
            .flatMap((entry) => JSON.parse(entry.output).data.rows);
          assert(found.some((row) => row.join(" ") === "South 19"));
          assert(found.some((row) => row.join(" ") === "North 12"));
          evidence.push(...found);
          if (hosted) responsive.push(programOutput);
          responsive.push(
            message(
              "compare",
              "North has **12** units. South has **19**. Total: 31.",
            ),
          );
        }
      } else if (chat.topic?.endsWith("the newsletter promotion")) {
        if (chat.step === 0) {
          assert.deepEqual(
            payload.tools.find((entry) => entry.name === "page_hide_section")
              .allowed_callers,
            ["direct"],
          );
          responsive.push(
            call("sections", "page_elements", {
              tab: "current",
              category: "sections",
              query: "Newsletter",
              offset: null,
            }),
          );
        } else if (chat.step === 1) {
          const result = JSON.parse(
            input.find(({ call_id }) => call_id === "sections").output,
          );
          assert.deepEqual(
            result.data.items.map(({ label }) => label),
            ["Newsletter promotion"],
          );
          responsive.push(
            call("hide", "page_hide_section", {
              tab: "current",
              ref: result.data.items[0].ref,
            }),
          );
        } else {
          const result = input.find(({ call_id }) => call_id === "hide").output;
          if (chat.topic.startsWith("Hide")) {
            assert.equal(JSON.parse(result).ok, true, result);
            assert.equal(JSON.parse(result).data.reloadToSeeChange, true);
            responsive.push(
              message("hide", "Newsletter promotion rule saved."),
            );
          } else {
            responsive.push(
              message("hide", "Newsletter promotion rule skipped."),
            );
          }
        }
      } else if (chat.topic === "Pin this tab and check activity") {
        if (chat.step === 0) {
          responsive.push(
            call("pin", "mods_run_command", {
              command: "pin-tab",
              tab: "current",
            }),
          );
        } else if (chat.step === 1) {
          const result = JSON.parse(
            input.find(({ call_id }) => call_id === "pin").output,
          );
          assert.equal(result.ok, true, JSON.stringify(result));
          responsive.push(
            call("logs", "mods_recent_activity", {
              query: "pin-tab",
              level: "all",
              limit: 5,
              offset: 0,
            }),
          );
        } else {
          const { data } = JSON.parse(
            input.find(({ call_id }) => call_id === "logs").output,
          );
          assert.equal(data.entries[0].action, "pin-tab");
          assert.equal(data.entries[0].outcome, "completed");
          assert.equal(data.entries[0].source, "assistant");
          responsive.push(message("pin", "Pin confirmed in the device log."));
        }
      } else if (
        chat.topic === "Apply my settings" ||
        chat.topic === "Decline my settings"
      ) {
        if (chat.step === 0)
          responsive.push(
            call("width", "mods_popup_width", {
              width: chat.topic.startsWith("Decline") ? 800 : 400,
            }),
            call("speed", "mods_playback_defaults", {
              speed: 1.75,
              preferred: null,
            }),
          );
        else {
          const results = input.filter(
            (entry) => entry.type === "function_call_output",
          );
          assert.equal(results.length, 2);
          const body = JSON.stringify(results);
          responsive.push(
            message(
              "settings",
              chat.topic.startsWith("Apply") && body.includes("true")
                ? "Applied both changes."
                : "Kept settings as they were.",
            ),
          );
        }
      } else {
        responsive.push(message("default", "Ready."));
      }
      chat.step++;
      chat.items.push(
        ...input
          .filter((entry) => entry.type === "function_call_output")
          .map((entry, i) => ({ ...entry, id: "fco_" + chat.step + "_" + i })),
        ...responsive,
      );
      const response = {
        id: "resp_" + ++number,
        object: "response",
        created_at: 1,
        completed_at: 2,
        status: "completed",
        model: "fixture",
        output: responsive,
        ...(chat.id ? { conversation: { id: chat.id } } : {}),
        error: null,
        incomplete_details: null,
        usage: {
          input_tokens: 60,
          output_tokens: 20,
          total_tokens: 80,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      };
      if (payload.store) responseCopies.add(response.id);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const event = (type, data) =>
        res.write(
          `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
        );
      event("response.created", {
        response: { ...response, status: "in_progress", output: [] },
      });
      if (!heldFirstReply && chat.topic === "Compare both windows") {
        heldFirstReply = true;
        await firstReply.promise;
      }
      for (const [index, item] of responsive.entries()) {
        event("response.output_item.added", { output_index: index, item });
        if (!payload.conversation && item.type === "message")
          event("response.output_text.delta", {
            output_index: index,
            item_id: item.id,
            content_index: 0,
            delta: item.content[0].text,
          });
        event("response.output_item.done", { output_index: index, item });
      }
      event("response.completed", { response });
      res.end();
    } catch (error) {
      faults.push(error);
      res.writeHead(500);
      res.end("Fixture failed");
    }
  });
  await new Promise((resolve) => server.listen(0, "localhost", resolve));
  return {
    server,
    base: "http://localhost:" + server.address().port,
    evidence,
    faults,
    chats,
    gatewayRequests,
    requestedTiers,
    releaseFirstReply: firstReply.resolve,
    responseCopies,
    compatibility,
  };
}

(async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "mods-assistant-browser-"),
  );
  const fixtureServer = await fixture();
  const {
    base,
    evidence,
    faults,
    chats,
    gatewayRequests,
    requestedTiers,
    responseCopies,
  } = fixtureServer;
  let browser;
  try {
    const extension = path.join(root, "extension");
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    const manifestPath = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    // The test provider and tab fixture share a loopback origin. Chrome's grant
    // prompt is outside the page DOM in headless Chromium.
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (p) => p !== "history",
    );
    manifest.permissions.push("history");
    manifest.host_permissions = [
      ...(manifest.host_permissions ?? []),
      "<all_urls>",
    ];
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    browser = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        args: [
          "--use-fake-device-for-media-stream",
          "--use-fake-ui-for-media-stream",
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    const worker =
      browser.serviceWorkers()[0] ??
      (await browser.waitForEvent("serviceworker"));
    const origin = "chrome-extension://" + new URL(worker.url()).host;
    const source = browser.pages()[0] ?? (await browser.newPage());
    await source.goto(base + "/north");
    // Opening the sidebar from a direct extension URL must not authorize it.
    const imposter = await browser.newPage();
    await imposter.goto(origin + "/assistant.html");
    await imposter
      .getByText("Open AI Assistant from the Browser Mods command palette.")
      .waitFor();
    const unsafe = await imposter.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({ url });
      return chrome.runtime.sendMessage({
        target: "background",
        type: "assistant-command",
        command: "pin-tab",
        tabId: tab.id,
        windowId: tab.windowId,
        url,
        mode: "tab",
      });
    }, base + "/north");
    assert.equal(
      unsafe.ok,
      false,
      "An ordinary tab cannot dispatch assistant commands",
    );
    const blockedRule = await imposter.evaluate(() =>
      chrome.runtime.sendMessage({
        type: "mods.pageRules.assistantHide",
      }),
    );
    assert.match(blockedRule.error, /Open AI Assistant in the sidebar/);
    await imposter.close();
    await worker.evaluate(async (api) => {
      await chrome.storage.local.set({
        "mods.scriptExplanations.v1": {
          provider: "custom",
          api: "responses",
          base: api + "/v1",
          model: "fixture",
          models: ["fixture", "fixture-assistant"],
          tier: "flex",
          effort: "low",
        },
      });
      await chrome.storage.sync.set({
        "mods.ui.v1.popupItems": [],
      });
      await chrome.windows.create({ url: api + "/south", focused: false });
    }, base);
    await source.bringToFront();
    await (
      await actionPopup(source, worker)
    )("Open side panel");
    const cdp = await browser.newCDPSession(source);
    const target = await until(async () => {
      const { targetInfos } = await cdp.send("Target.getTargets");
      return targetInfos.find(
        (info) => info.url === origin + "/assistant.html",
      );
    }, "Assistant panel target missing");
    const { sessionId } = await cdp.send("Target.attachToTarget", {
      targetId: target.targetId,
      flatten: false,
    });
    let lastId = 0;
    const responses = new Map();
    cdp.on(
      "Target.receivedMessageFromTarget",
      ({ sessionId: other, message }) => {
        if (other !== sessionId) return;
        const result = JSON.parse(message);
        const resolve = responses.get(result.id);
        if (resolve) resolve(result);
      },
    );
    async function send(method, params = {}) {
      const id = ++lastId;
      const result = new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(Error("Panel protocol timed out")),
          5000,
        );
        responses.set(id, (response) => {
          clearTimeout(timer);
          responses.delete(id);
          if (response.error) reject(Error(response.error.message));
          else resolve(response.result);
        });
      });
      await cdp.send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      });
      return result;
    }
    async function evaluate(expression) {
      const value = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        userGesture: true,
      });
      if (value.exceptionDetails)
        throw Error(
          value.exceptionDetails.exception?.description ??
            value.exceptionDetails.text,
        );
      return value.result.value;
    }
    async function reloadPanel() {
      // Page.reload can acknowledge the request while the old controls
      // are still clickable. Wait for the new document before interacting.
      const loader = async () =>
        (await send("Page.getFrameTree")).frameTree.frame.loaderId;
      const previous = await loader();
      await send("Page.reload");
      await until(async () => {
        const current = await loader();
        return current && current !== previous;
      }, "Assistant panel did not navigate on reload");
      await waitForText("What are you working on?");
      const historyTop = () =>
        evaluate(
          `document.querySelector('button[aria-label="Chat history"]')?.getBoundingClientRect().top`,
        );
      const before = await historyTop();
      await until(
        () =>
          evaluate(
            `document.querySelector('[aria-label="Assistant method"]')?.disabled === false`,
          ),
        "Assistant profile did not load",
      );
      assert.equal(
        await historyTop(),
        before,
        "Profile loading moved Chat history under the pointer",
      );
      assert.equal(
        await evaluate(
          `Array.from(document.querySelectorAll(".mods-side-nav button, .mods-side-nav [data-slot=select-value]")).every(el => el.scrollWidth <= el.clientWidth)`,
        ),
        true,
        "Sidebar navigation clipped a control",
      );
    }
    async function waitForText(text) {
      try {
        await until(
          () =>
            evaluate(
              `document.body?.innerText.includes(${JSON.stringify(text)})`,
            ),
          text,
        );
      } catch (error) {
        if (faults.length) throw faults[0];
        throw Error(
          `${error.message}\n${await evaluate("document.body?.innerText")}`,
        );
      }
    }
    async function click(label) {
      const selector = `Array.from(document.querySelectorAll('button,[role=option]')).find(e=>!e.disabled&&(e.getAttribute('aria-label')===${JSON.stringify(label)}||e.textContent.trim()===${JSON.stringify(label)}))`;
      const bounds = await until(
        () =>
          evaluate(`(() => {
          const button = ${selector};
          if (!button) return null;
          button.scrollIntoView({ block: "nearest" });
          // A closing menu can still intercept the next click.
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return hit && button.contains(hit) ? rect.toJSON() : null;
        })()`),
        "Missing " + label,
      );
      const x = bounds.x + bounds.width / 2;
      const y = bounds.y + bounds.height / 2;
      await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
      await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
    }
    // Activate controls without depending on headless focus across browser targets.
    async function activate(label) {
      await until(
        () =>
          evaluate(`(() => {
          const button = Array.from(document.querySelectorAll("button")).find(
            (element) => !element.disabled && (element.getAttribute("aria-label") === ${JSON.stringify(label)} || element.textContent.trim() === ${JSON.stringify(label)}),
          );
          if (!button) return false;
          button.click();
          return true;
        })()`),
        "Could not activate " + label,
      );
    }
    async function prompt(text) {
      await evaluate(`(() => {
        const input = document.querySelector("textarea");
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,${JSON.stringify(text)});
        input.dispatchEvent(new InputEvent("input",{bubbles:true}));
      })()`);
      await click("Send");
    }
    async function layoutReady() {
      await send("Runtime.evaluate", {
        expression:
          "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
        awaitPromise: true,
      });
    }
    async function screenshot(name, width) {
      // Exercise the same viewport whether or not screenshots are saved.
      if (width) {
        await send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 760,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await layoutReady();
      }
      if (!process.env.MODS_ASSISTANT_SCREENSHOTS) return;
      await fs.mkdir(process.env.MODS_ASSISTANT_SCREENSHOTS, {
        recursive: true,
      });
      const result = await send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      await fs.writeFile(
        path.join(process.env.MODS_ASSISTANT_SCREENSHOTS, name + ".png"),
        Buffer.from(result.data, "base64"),
      );
    }
    await waitForText("What are you working on?");
    await evaluate(`(() => {
        const input = document.querySelector("textarea");
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,"Check this panel.");
        input.dispatchEvent(new InputEvent("input",{bubbles:true}));
      })()`);
    await worker.evaluate(() =>
      chrome.storage.sync.set({
        "mods.ui.v1.popupItems": ["repair-site-style"],
      }),
    );
    await (
      await actionPopup(source, worker)
    )("Repair dark mode with AI");
    await until(
      () =>
        evaluate(
          'document.querySelector("textarea").value.startsWith("Check this panel.") && document.querySelector("textarea").value.includes("mods_set_site_style")',
        ),
      "Repair draft was not appended",
    );
    await screenshot("style-repair");
    // Drive the shadcn Select with its keyboard controls. Denial of the blanket
    // grant leaves the already permitted fixture origins accessible.
    await click("Assistant access");
    await click("All tabs");
    await waitForText("All regular Chrome windows");
    await prompt("Compare both windows");
    await until(
      () =>
        requestedTiers.some(({ topic }) => topic === "Compare both windows"),
      "The first reply did not start",
    );
    await click("Assistant service tier");
    await click("Priority");
    const tierLabel = () =>
      evaluate(
        `document.querySelector('[aria-label="Assistant service tier"]')?.textContent?.trim()`,
      );
    await until(
      async () => (await tierLabel()) === "Priority",
      "Sidebar did not save Priority",
    );
    await click("Assistant model");
    await click("fixture-assistant");
    const modelLabel = () =>
      evaluate(
        `document.querySelector('[aria-label="Assistant model"]')?.textContent?.trim()`,
      );
    await until(
      async () => (await modelLabel()) === "fixture-assistant",
      "Assistant model was not saved",
    );
    await click("Assistant reasoning effort");
    await click("High effort");
    const effortLabel = () =>
      evaluate(
        `document.querySelector('[aria-label="Assistant reasoning effort"]')?.textContent?.trim()`,
      );
    await until(
      async () => (await effortLabel()) === "High effort",
      "Sidebar did not save reasoning effort",
    );
    fixtureServer.releaseFirstReply();
    await waitForText("Total: 31.");
    assert(evidence.length >= 2);
    assert.deepEqual(
      new Set(
        requestedTiers
          .filter(({ topic }) => topic === "Compare both windows")
          .map(({ tier }) => tier),
      ),
      new Set(["flex"]),
    );
    await screenshot("assistant-conversation", 420);
    assert.deepEqual(
      new Set(
        requestedTiers
          .filter(({ topic }) => topic === "Compare both windows")
          .map(({ model, effort }) => [model, effort].join(":")),
      ),
      new Set(["fixture:low"]),
    );
    await prompt("Compare both windows directly");
    await waitForText("0 programmatic");
    assert(evidence.length >= 4, "Both routes should read both tables");
    assert.deepEqual(
      new Set(
        requestedTiers
          .filter(({ topic }) => topic === "Compare both windows directly")
          .map(({ tier }) => tier),
      ),
      new Set(["priority"]),
    );
    assert.equal(
      await worker.evaluate(async () => {
        const key = "mods.scriptExplanations.v1";
        return (await chrome.storage.local.get(key))[key].tier;
      }),
      "flex",
      "The shared AI provider setting must stay unchanged",
    );

    assert.deepEqual(
      new Set(
        requestedTiers
          .filter(({ topic }) => topic === "Compare both windows directly")
          .map(({ model, effort }) => [model, effort].join(":")),
      ),
      new Set(["fixture-assistant:high"]),
    );
    assert.equal(
      await worker.evaluate(
        async () =>
          (await chrome.storage.local.get("mods.scriptExplanations.v1"))[
            "mods.scriptExplanations.v1"
          ].model,
      ),
      "fixture",
    );

    await prompt("Apply my settings");
    await waitForText("Review proposed actions");
    assert.equal(
      await worker.evaluate(
        async () =>
          (await chrome.storage.sync.get("mods.ui.v1.popupWidth"))[
            "mods.ui.v1.popupWidth"
          ],
      ),
      undefined,
    );
    const narrowWindow = async (height) =>
      send("Emulation.setDeviceMetricsOverride", {
        width: 320,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
    await narrowWindow(650);
    await until(
      () =>
        evaluate(`(() => {
          const approval = document.querySelector('[data-slot="ai-confirmation"] footer');
          const chat = document.querySelector('[data-slot="ai-message-scroller"]');
          return window.innerHeight === 650 && approval && chat &&
            approval.getBoundingClientRect().bottom <= chat.getBoundingClientRect().bottom;
        })()`),
      "The approval buttons were clipped when the panel got narrower",
    );
    await evaluate(
      `document.querySelector('[data-slot="ai-message-scroller"]').scrollTop = 0`,
    );
    await waitForText("Latest");
    await narrowWindow(670);
    assert.equal(
      await evaluate(
        `document.querySelector('[data-slot="ai-message-scroller"]').scrollTop`,
      ),
      0,
      "Resizing moved a reader away from earlier messages",
    );
    await activate("Latest");
    await narrowWindow(760);
    await screenshot("assistant-approval-narrow", 320);
    await reloadPanel();
    await waitForText("All regular Chrome windows");
    await until(
      async () => (await tierLabel()) === "Priority",
      "Priority did not survive sidebar reload",
    );
    await until(
      async () => (await modelLabel()) === "fixture-assistant",
      "Assistant model did not survive sidebar reload",
    );
    await until(
      async () => (await effortLabel()) === "High effort",
      "Reasoning effort did not survive sidebar reload",
    );
    await click("Assistant reasoning effort");
    await click("Default effort");
    await until(
      async () => (await effortLabel()) === "Default effort",
      "Sidebar did not restore the default effort",
    );
    await click("Assistant model");
    await click("Task model · fixture");
    await until(
      async () => (await modelLabel()) === "Task model · fixture",
      "The task model did not finish applying",
    );
    await until(
      () =>
        evaluate(`(() => {
        const chat = Array.from(document.querySelectorAll("button.history-title"))
          .find((button) => button.title === "Compare both windows");
        if (chat) {
          chat.click();
          return true;
        }
        const history = document.querySelector('button[aria-label="Chat history"]');
        if (history?.getAttribute("aria-expanded") === "false") history.click();
        return false;
      })()`),
      "Could not reopen the saved chat",
    );
    await click("Resume pending review");
    await waitForText("Review proposed actions");

    await activate("Approve actions");
    await waitForText("Applied both changes.");
    assert.deepEqual(
      new Set(
        requestedTiers
          .filter(({ topic }) => topic === "Apply my settings")
          .map(({ model, effort }) => [model, effort].join(":")),
      ),
      new Set(["fixture-assistant:high"]),
      "A resumed review retains the model and effort that started the turn",
    );
    assert.equal(
      await worker.evaluate(
        async () =>
          (await chrome.storage.sync.get("mods.ui.v1.popupWidth"))[
            "mods.ui.v1.popupWidth"
          ],
      ),
      400,
    );
    assert.equal(
      await worker.evaluate(
        async () =>
          (await chrome.storage.local.get("mods.playbackSpeed.v1"))[
            "mods.playbackSpeed.v1"
          ]?.rate,
      ),
      1.75,
    );
    await prompt("Decline my settings");
    await waitForText("Review proposed actions");
    await click("Decline");
    await waitForText("Kept settings as they were.");
    assert.deepEqual(
      new Set(
        requestedTiers
          .filter(({ topic }) => topic === "Decline my settings")
          .map(({ model, effort }) => [model, effort].join(":")),
      ),
      new Set(["fixture:low"]),
      "The newly selected model should answer subsequent turns in the same chat",
    );
    assert.equal(
      await worker.evaluate(
        async () =>
          (await chrome.storage.sync.get("mods.ui.v1.popupWidth"))[
            "mods.ui.v1.popupWidth"
          ],
      ),
      400,
    );
    const isPinned = () =>
      worker.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({ url });
        return tab?.pinned;
      }, base + "/north");
    await prompt("Pin this tab and check activity");
    await waitForText("Review proposed actions");
    assert.equal(await isPinned(), false);
    await activate("Approve action");
    await waitForText("Pin confirmed in the device log.");
    assert.equal(await isPinned(), true);
    await click("Tools");
    await evaluate(
      `document.querySelector(".assistant-device-activity summary").click()`,
    );
    await waitForText("Completed");
    await screenshot("assistant-device-activity", 360);
    assert.equal(
      await evaluate(
        `(()=>{const list=document.querySelector('.assistant-tools > ul');return list.tabIndex===0&&list.scrollHeight>list.clientHeight&&list.clientHeight<=290;})()`,
      ),
      true,
    );
    await click("Close tools");

    await click("New chat");
    await click("Chat history");
    await click("Compare both windows");
    await waitForText("Total: 31.");
    assert.equal(chats.size, 1);
    await click("Chat history");
    await click("Delete chat Compare both windows");
    await activate("Approve action");
    await until(
      () => chats.size === 0,
      "Remote conversation was not deleted",
    ).catch(async (error) => {
      if (faults.length) throw faults[0];
      throw Error(
        `${error.message}\n${await evaluate("document.body?.innerText")}`,
      );
    });

    // Save the override through Options, then use the same saved key for chat
    // creation, inference, tool continuations, history, and remote cleanup.
    assert.equal(gatewayRequests.length, 0);
    const options = await browser.newPage();
    await options.goto(origin + "/options.html#AI%20provider");
    const provider = options.getByRole("region", {
      name: "AI provider settings",
    });
    await provider
      .getByLabel("API key", { exact: true })
      .fill("fixture-gateway-key");
    await provider.getByRole("button", { name: "Save API key" }).click();
    await provider.getByText("API key saved.", { exact: true }).waitFor();
    const override = provider.getByLabel("Conversations base URL (optional)");
    assert.equal(await override.inputValue(), "");
    await override.fill(base + "/conversation-gateway/v1/");
    await provider.getByRole("button", { name: "Save provider" }).click();
    await provider
      .getByText("Provider settings saved.", { exact: true })
      .waitFor();
    await options.reload();
    assert.equal(
      await override.inputValue(),
      base + "/conversation-gateway/v1",
    );
    await provider
      .getByText(
        "Key saved on this device for localhost:" + new URL(base).port + ".",
        { exact: true },
      )
      .waitFor();
    if (process.env.MODS_ASSISTANT_SCREENSHOTS) {
      await provider.screenshot({
        path: path.join(
          process.env.MODS_ASSISTANT_SCREENSHOTS,
          "conversations-provider.png",
        ),
      });
    }
    await source.bringToFront();
    await waitForText("What are you working on?");
    await click("Assistant service tier");
    await click("Default tier");
    await until(
      async () => (await tierLabel()) === "Default tier",
      "Sidebar did not restore the provider tier",
    );
    const beforeProviderRun = requestedTiers.length;
    await prompt("Compare both windows");
    await waitForText("Total: 31.");
    const gatewayChat = [...chats.keys()][0];
    assert(gatewayChat);
    assert.deepEqual(
      new Set(requestedTiers.slice(beforeProviderRun).map(({ tier }) => tier)),
      new Set(["flex"]),
    );
    const gateway = "/conversation-gateway/v1";
    assert(
      gatewayRequests.some(({ path }) => path === gateway + "/conversations"),
    );
    assert(
      gatewayRequests.filter(({ path }) => path === gateway + "/responses")
        .length >= 6,
    );
    await click("New chat");
    await click("Chat history");
    await click("Compare both windows");
    await waitForText("Total: 31.");
    assert(
      gatewayRequests.some(
        ({ path, method }) =>
          method === "GET" &&
          path === `${gateway}/conversations/${gatewayChat}/items`,
      ),
    );
    await click("Chat history");
    await click("Delete chat Compare both windows");
    await activate("Approve action");
    await until(() => chats.size === 0, "Override chat was not deleted");
    assert(
      gatewayRequests.some(
        ({ path, method }) =>
          method === "DELETE" &&
          path === `${gateway}/conversations/${gatewayChat}`,
      ),
    );

    await source.bringToFront();
    await click("New chat");
    await prompt("Preview hiding the newsletter promotion");
    await waitForText("Review proposed actions");
    await waitForText("#promo");
    await screenshot("assistant-hide-section-review", 360);
    await activate("Decline");
    await waitForText("Newsletter promotion rule skipped.");
    const savedRules = () =>
      worker.evaluate(async () => {
        const key = "mods.pageRules.v1";
        return (await chrome.storage.local.get(key))[key] ?? [];
      });
    assert.deepEqual(await savedRules(), []);
    assert.equal(await source.locator("#promo").isVisible(), true);

    await prompt("Hide the newsletter promotion");
    await waitForText("Review proposed actions");
    await activate("Approve action");
    await waitForText("Newsletter promotion rule saved.");
    const [rule] = await savedRules();
    assert.equal(rule.action, "hide-element");
    assert.equal(rule.scope, "exact");
    assert.equal(rule.source, base + "/north");
    await source.reload();
    await source.locator("#promo").waitFor({ state: "hidden" });
    assert.equal(await source.locator("#promo").count(), 1);
    assert.equal(await source.locator("#account-alert").isVisible(), true);
    assert.equal(
      await source.locator("html").getAttribute("data-inline-ran"),
      "yes",
    );
    await source.goto(base + "/north?variant=1");
    assert.equal(await source.locator("#promo").isVisible(), true);
    await source.bringToFront();
    const protectedTab = await worker.evaluate(async () => {
      const [current] = await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true,
      });
      return chrome.tabs.create({
        windowId: current.windowId,
        url: "chrome://extensions/",
        active: true,
      });
    });
    const countTabs = () =>
      worker.evaluate(async () => (await chrome.tabs.query({})).length);
    const tabCount = await countTabs();
    await click("New chat");
    await prompt("Inspect the previous page's live HTML");
    await waitForText("Inspected the previous tab in place.");
    assert.equal(await countTabs(), tabCount);
    assert.equal(
      await worker.evaluate(
        async (id) => (await chrome.tabs.get(id)).active,
        protectedTab.id,
      ),
      true,
    );
    await worker.evaluate((id) => chrome.tabs.remove(id), protectedTab.id);
    await source.bringToFront();
    await click("New chat");
    await prompt("Use DevTools to observe request initiators");
    await waitForText("Observe network metadata for 3 seconds");
    const isDebuggerAttached = () =>
      worker.evaluate(async (address) => {
        const tab = (await chrome.tabs.query({})).find(
          (entry) => entry.url === address,
        );
        if (tab?.id === undefined) return false;
        try {
          await chrome.debugger.sendCommand(
            { tabId: tab.id },
            "Page.getFrameTree",
          );
          return true;
        } catch {
          return false;
        }
      }, base + "/north?variant=1");
    assert.equal(await isDebuggerAttached(), false);
    await activate("Approve action");
    await until(isDebuggerAttached, "The approved debugger did not attach");
    await source.evaluate(() => {
      let count = 0;
      const send = setInterval(() => {
        void window.captureFixtureResource();
        if (++count === 6) clearInterval(send);
      }, 250);
    });
    await waitForText("Observed a script-initiated request.");
    assert.equal(await isDebuggerAttached(), false);
    await click("New chat");
    await prompt("Change this fixture using DevTools");
    await waitForText("Runtime.evaluate");
    assert.equal(await source.title(), "North inventory");
    await activate("Approve action");
    await waitForText("DevTools change applied.");
    assert.equal(await source.title(), "Updated fixture");
    await click("New chat");
    await prompt("Remove the fixture inline script");
    await waitForText("Review proposed actions");
    await activate("Approve action");
    await waitForText("Inline script rule saved.");
    await source.reload();
    assert.equal(
      await source.locator("html").getAttribute("data-inline-ran"),
      null,
    );
    await source.bringToFront();
    await prompt("Check the fixture rewrite");
    await waitForText("Rewrite verified.");
    await click("New chat");
    await prompt("Change this fixture using DevTools");
    await waitForText("Runtime.evaluate");
    await activate("Approve action");
    await waitForText("DevTools change applied.");
    assert.equal(await source.title(), "Updated fixture");
    await source.reload();
    assert.equal(
      await source.locator("html").getAttribute("data-inline-ran"),
      null,
    );
    await click("New chat");
    await prompt("Switch the fixture rewrite to on demand");
    await waitForText("Review proposed actions");
    await activate("Approve action");
    await waitForText("On-demand mode saved.");
    await until(
      async () => !(await isDebuggerAttached()),
      "On-demand rule left the debugger attached",
    );
    await source.reload();
    assert.equal(
      await source.locator("html").getAttribute("data-inline-ran"),
      "yes",
    );
    await prompt("Reload the fixture with rules");
    await waitForText("Review proposed actions");
    await Promise.all([source.waitForNavigation(), activate("Approve action")]);
    await waitForText("Reload with rules requested.");
    assert.equal(
      await source.locator("html").getAttribute("data-inline-ran"),
      null,
    );
    await until(
      async () => !(await isDebuggerAttached()),
      "Reload with rules left the debugger attached",
    );
    await click("New chat");
    await prompt("Create a disabled fixture rewrite");
    await waitForText("Review proposed actions");
    await activate("Approve action");
    await waitForText("Disabled fixture rule saved.");
    const created = (await savedRules()).find(
      (rule) => rule.name === "Fixture only",
    );
    assert.equal(created.enabled, false);
    assert.equal(created.reloadOnly, true);
    await click("Assistant permission mode");
    await click("Full access");
    await click("New chat");
    await prompt("Create a disabled fixture rewrite");
    await waitForText("Disabled fixture rule saved.");
    assert.equal(
      (await savedRules()).filter((rule) => rule.name === "Fixture only")
        .length,
      2,
    );
    await source.bringToFront();
    await source.evaluate(() => {
      document.body.insertAdjacentHTML(
        "beforeend",
        '<form action="/search" method=post role=search><input name=q type=search value="unlisted query"><input type=hidden name=csrf value="unlisted challenge"><button>Search</button></form><form action="/mail" method=post><input name=note value="review only"><button>Send</button></form>',
      );
      window.operations = [];
      document.addEventListener("submit", (event) => {
        event.preventDefault();
        window.operations.push(event.submitter.textContent);
      });
    });
    await click("New chat");
    await prompt("Use the catalog then send the note");
    await waitForText("Review proposed actions");
    assert.deepEqual(await source.evaluate(() => window.operations), [
      "Search",
    ]);
    await waitForText("review only");
    await activate("Approve action");
    await waitForText("The test send was requested once.");
    assert.deepEqual(await source.evaluate(() => window.operations), [
      "Search",
      "Send",
    ]);
    await evaluate(`document.querySelector('[data-slot="ai-tool"]').open=true`);
    await until(
      () =>
        evaluate(
          `(()=>{const list=document.querySelector('[aria-label="Tool call history"]'); return list.scrollHeight>list.clientHeight&&list.clientHeight<=240&&list.scrollTop>0;})()`,
        ),
      "Activity did not remain scrollable",
    );
    const history = await evaluate(
      `document.querySelector('[aria-label="Tool call history"]').innerText`,
    );
    assert.match(history, /visible controls/);
    assert.match(history, /localhost/);
    assert.match(history, /1 item/);
    assert.doesNotMatch(history, /unlisted|review only/);
    await screenshot("assistant-tool-calls", 360);
    await evaluate(
      `document.querySelector('[data-slot="ai-tool"]').open=false`,
    );
    await click("Assistant permission mode");
    await click("Manual approval");
    const diagnostic = fixtureServer.compatibility;
    const optionsPage = await browser.newPage();
    await optionsPage.goto(origin + "/options.html#AI%20Assistant");
    await optionsPage.locator(".assistant-tool").first().waitFor();
    diagnostic.definitions = await optionsPage.evaluate(async () => {
      const result = {};
      for (const button of document.querySelectorAll(
        ".assistant-tool button[aria-expanded]",
      )) {
        button.click();
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        const def = JSON.parse(
          button.closest(".assistant-tool").querySelector("pre").textContent,
        );
        result[def.name] = def;
      }
      return result;
    });
    await optionsPage.close();
    await worker.evaluate(async () => {
      await chrome.history.addUrl({
        url: "https://fixture.invalid/example?private=yes#secret",
      });
      await chrome.storage.local.set({
        "mods.assistant.controls.v1": {
          api: "Fixture custom prompt",
          disabled: ["browser_focus_tab"],
          enabledLibrary: ["history_search"],
        },
      });
    });
    await source.bringToFront();
    await click("New chat");
    await prompt("History tool probe");
    await waitForText("Found fixture visit.");
    await worker.evaluate(() =>
      chrome.storage.local.remove("mods.assistant.controls.v1"),
    );
    await click("New chat");
    await source.evaluate(() => {
      const clue = document.createElement("canvas");
      const context = clue.getContext("2d");
      context.font = "24px sans-serif";
      context.fillText("South inventory", 10, 40);
      document.body.prepend(clue);
    });
    await prompt("Visual lookup");
    await waitForText("Image received.");
    diagnostic.unavailable = true;
    await click("New chat");
    await prompt("Fallback history probe");
    await waitForText("Using local chat.");
    await waitForText("Ready.");
    await until(
      () =>
        worker.evaluate(async () =>
          Object.entries(await chrome.storage.sync.get(null)).some(
            ([key, value]) =>
              key.startsWith("mods.assistant.transcript.") &&
              value.chat.title === "Fallback history probe" &&
              value.messages.some((entry) => entry.role === "assistant"),
          ),
        ),
      "Fallback reply did not reach Chrome Sync",
    );
    await reloadPanel();
    await click("Chat history");
    await click("Fallback history probe");
    await waitForText("Ready.");
    await prompt("Second fallback turn");
    await until(
      () =>
        diagnostic.localInputs.some(
          (items) =>
            JSON.stringify(items).includes("Fallback history probe") &&
            JSON.stringify(items).includes("Second fallback turn"),
        ),
      "Previous local context was not sent",
    );
    await provider.getByRole("button", { name: "Test Conversations" }).click();
    await provider
      .getByRole("status")
      .filter({ hasText: "Test Conversations failed" })
      .waitFor();
    await provider
      .getByRole("button", { name: "Test Responses streaming" })
      .click();
    await provider
      .getByRole("status")
      .filter({ hasText: "Test Responses streaming passed" })
      .waitFor();
    await provider
      .getByText("Use local chat instead of the Conversations API", {
        exact: true,
      })
      .click();
    await provider.getByRole("button", { name: "Save provider" }).click();
    await provider
      .getByText("Provider settings saved.", { exact: true })
      .waitFor();
    const before = diagnostic.conversationCalls;

    await source.bringToFront();
    await click("New chat");
    await click("Assistant service tier");
    await click("Ultrafast");
    await until(
      async () => (await tierLabel()) === "Ultrafast",
      "Sidebar did not save Ultrafast",
    );
    await prompt("Intentional local chat");
    await waitForText("Ready.");
    assert.equal(
      requestedTiers.find(({ topic }) => topic === "Intentional local chat")
        .tier,
      "ultrafast",
    );
    assert.equal(diagnostic.conversationCalls, before);
    assert(
      !(await evaluate("document.body.innerText")).includes(
        "Using local chat.",
      ),
    );
    await evaluate(`(() => {
      const items = [];
      const thread = "5bccb414-bdb2-4c60-9d83-b649672d7fcf";
      const turn = "turn-one";
      const fixture = window.codexFixture = {connections: 0, logins: 0, signedIn: false, failCheck: false};
      window.WebSocket = class extends EventTarget {
        readyState = WebSocket.CONNECTING;
        static CONNECTING = 0;
        static OPEN = 1;
        constructor(url) {
          super();
          if (url !== "ws://127.0.0.1:8878/codex") throw Error("Unexpected socket");
          fixture.connections++;
          queueMicrotask(() => {
            this.readyState = WebSocket.OPEN;
            this.dispatchEvent(new Event("open"));
          });
        }
        close() { this.dispatchEvent(new Event("close")); }
        send(raw) {
            const frame = JSON.parse(raw);
            if (frame.token === "fixture-token") return;
            const emit = (value) => queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {data:JSON.stringify(value)})));
            const rpc = (message) => emit({event:"codex-rpc",message});
            if (frame.action === "codex-session") {
              emit({event:"codex-ready",protocol:1,environment:"Local Linux"});
              return;
            }
            const {method,id,params,result} = frame.message;
            if (method === "initialized") return;
            const invoke=(id,tool,args)=>rpc({id,method:"item/tool/call",params:{threadId:thread,turnId:turn,callId:id,tool,arguments:args}});
            if(id==="unauthorized"){
              fixture.denied=!result.success&&result.contentItems.length===1&&result.contentItems[0].type==="inputText";
              return invoke("visual","page_screenshot",{tab:"current",crop:null});
            }
            if(id==="visual"){
              const [metadata,image]=result.contentItems;
              fixture.capture=[metadata.text.slice(0,180),image?.type,image?.imageUrl?.startsWith("data:image/jpeg;base64,"),metadata.text.length<500];
              return invoke("codex-buttons","page_elements",{tab:"current",category:"buttons",query:null,offset:null});
            }
            if(id==="codex-buttons"){
              const buttons=JSON.parse(result.contentItems[0].text).data.items;
              fixture.send=buttons.find(item=>item.label==="Send").ref;
              return invoke("codex-query","page_submit_search",{tab:"current",ref:buttons.find(item=>item.label==="Search").ref});
            }
            if(id==="codex-query"){
              if(!JSON.parse(result.contentItems[0].text).data.submitted)throw Error("No search");
              return invoke("codex-send","page_click_button",{tab:"current",ref:fixture.send});
            }
            if(id==="codex-send"){
              if(!JSON.parse(result.contentItems[0].text).data.submitted)throw Error("No submission");
              return invoke("lookup","browser_list_tabs",{query:"/south",offset:null});
            }
            if(id==="lookup"){
              const tab=JSON.parse(result.contentItems[0].text).data.items[0]?.tab;
              return invoke("page-call","browser_focus_tab",{tab});
            }
            if (id === "page-call") {
              const text = result.success ? "Codex read the test page." : "Codex page tool failed.";
              items.push({type:"agentMessage",text});
              rpc({method:"item/agentMessage/delta",params:{threadId:thread,turnId:turn,delta:text}});
              rpc({method:"turn/completed",params:{threadId:thread,turn:{id:turn,status:"completed"}}});
              return;
            }
            if (method === "initialize") rpc({id,result:{}});
            if (method === "account/read") {
              if (fixture.failCheck) {
                fixture.failCheck = false;
                rpc({id,error:{code:-32603,message:"workspace routing discovery failed"}});
              } else rpc({id,result:{account: fixture.signedIn ? {type:"chatgpt"} : null}});
            }
            if (method === "account/login/start") {
              fixture.logins++;
              rpc({id,result:{loginId:"fixture-login",userCode:"TEST-CODE",verificationUrl:"https://example.test/device"}});
              fixture.completeLogin = () => {
                fixture.signedIn = true;
                fixture.failCheck = true;
                rpc({method:"account/login/completed",params:{loginId:"fixture-login",success:true}});
              };
            }
            if (method === "model/list") rpc({id,result:{data:[{id:"fixture",displayName:"Fixture",isDefault:true,supportedReasoningEfforts:[{reasoningEffort:"high"}],serviceTiers:[{id:"priority",name:"Priority"}],availableAccessPrograms:{cyber:["standard","daybreakBlue"]}}]}});
            if (method === "thread/start" && params.dynamicTools.some(tool => tool.name === "page_screenshot") && params.developerInstructions.includes("page_screenshot")) rpc({id,result:{thread:{id:thread}}});
            if (method === "thread/turns/list") rpc({id,result:{data:[{items}]}});
            if (method === "turn/start") {
              if(params.sandboxPolicy?.networkAccess!==false)throw Error("Unexpected Codex network access");
              if (params.cyberAccessProgram !== "daybreakBlue") throw Error("Daybreak selection was lost");
              if (params.sandboxPolicy?.type !== "workspaceWrite") throw Error("Execution selection was lost");
              items.push({type:"userMessage",content:params.input});
              rpc({id,result:{turn:{id:turn}}});
              fixture.preferences=[params.effort,params.serviceTierForTurn];
              invoke("unauthorized","page_screenshot",{tab:"tab-123456",crop:null});
            }
        }
      };
    })()`);
    await worker.evaluate(() =>
      chrome.storage.local.set({
        "mods.assistant.codex.localhost": {
          enabled: true,
          token: "fixture-token",
        },
      }),
    );
    await click("Assistant method");
    await click("Codex");

    await activate("Sign in with ChatGPT");
    await waitForText("TEST-CODE");
    await evaluate("window.codexFixture.completeLogin()");
    await waitForText("workspace routing discovery failed");
    await waitForText("Account status unavailable");
    assert(
      !(await evaluate("document.body.innerText")).includes(
        "Sign in with ChatGPT",
      ),
    );
    await activate("Retry account check");
    await waitForText("Signed in");
    assert.deepEqual(
      await evaluate(
        "[window.codexFixture.connections, window.codexFixture.logins]",
      ),
      [1, 1],
    );
    await click("Codex reasoning effort");
    await click("High");
    await click("Codex service tier");
    await click("Priority");
    await click("Browser scope");
    await click("All tabs");
    await screenshot("codex-chat", 360);
    await until(
      () =>
        evaluate(
          `document.querySelector('[aria-label="Browser scope"]')?.getAttribute('aria-expanded') === 'false' && !document.querySelector('[role="listbox"]')`,
        ),
      "Scope menu did not close",
    );
    // The scope menu restores focus as the panel repaints at the new width.
    await layoutReady();
    await click("Codex settings");
    await until(
      () =>
        evaluate(
          `Boolean(document.querySelector('.codex-menu .assistant-access ul li'))`,
        ),
      "Codex tool menu did not finish opening",
    ).catch(async (error) => {
      const focus = await evaluate(`({
        focused: document.activeElement?.getAttribute('aria-label'),
        menuOpen: Boolean(document.querySelector('.codex-menu')),
        scopeOpen: Boolean(document.querySelector('[role="listbox"]')),
        width: window.innerWidth
      })`);
      throw Error(`${error.message} ${JSON.stringify(focus)}`);
    });
    await waitForText("Network access for workspace commands is off.");
    for (const enabled of [true, false]) {
      await worker.evaluate(async (workspaceNetwork) => {
        const key = "mods.assistant.controls.v1";
        const previous = (await chrome.storage.local.get(key))[key];
        await chrome.storage.local.set({
          [key]: { ...previous, workspaceNetwork },
        });
      }, enabled);
      await waitForText(
        `Network access for workspace commands is ${enabled ? "on" : "off"}.`,
      );
    }
    await screenshot("codex-settings", 420);
    assert.equal(
      await evaluate(
        `(()=>{const list=document.querySelector('.codex-menu .assistant-access ul');list.parentElement.open=true; const works=list.tabIndex===0&&list.scrollHeight>list.clientHeight&&list.clientHeight<=290;list.parentElement.open=false;return works;})()`,
      ),
      true,
    );
    // Resizing and opening the tool drawer can reposition the popover.
    // Let the layout settle before targeting its combobox with the mouse.
    await layoutReady();
    await click("Codex execution access");
    await click("Codex · Workspace write");
    await click("Daybreak access");
    await click("Daybreak Blue");
    await click("Browser tool approvals");
    await click("Auto-approve browser actions");
    await waitForText(
      "You confirm sends, orders and other external changes once per action.",
    );
    await click("Browser tool approvals");
    await click("Ask for browser actions");
    await click("Browser tool approvals");
    await click("Auto-approve browser actions");
    await click("Close codex settings");
    await click("Dictate");
    await waitForText("Recording…");
    await new Promise((resolve) => setTimeout(resolve, 350));
    await click("Stop and insert transcript");
    await until(
      () =>
        evaluate(
          'document.querySelector("textarea").value === "Read this page with Codex"',
        ),
      "Stop did not insert transcript",
    );
    await click("Dictate");
    await waitForText("Recording…");
    await new Promise((resolve) => setTimeout(resolve, 350));
    await evaluate(`(()=>{
      const capture=chrome.tabs.captureVisibleTab.bind(chrome.tabs);
      chrome.tabs.captureVisibleTab=async(...args)=>{
        chrome.tabs.captureVisibleTab=capture;
        throw Error("Either the <all_urls> or activeTab permission is required.");
      };
    })()`);
    await click("Send");
    await waitForText("Grant all sites and retry");
    await screenshot("capture-access", 360);
    await click("Grant all sites and retry");
    await waitForText("Review proposed actions");
    assert.deepEqual(await source.evaluate(() => window.operations), [
      "Search",
      "Send",
      "Search",
    ]);
    await activate("Approve action");
    await waitForText("Codex read the test page.");
    assert.deepEqual(await source.evaluate(() => window.operations), [
      "Search",
      "Send",
      "Search",
      "Send",
    ]);
    assert.deepEqual(await evaluate("window.codexFixture.preferences"), [
      "high",
      "priority",
    ]);
    assert.equal(await evaluate("window.codexFixture.denied"), true);
    const capture = await evaluate("window.codexFixture.capture");
    assert.deepEqual(capture.slice(1), ["inputImage", true, true], capture[0]);
    await click("Assistant method");
    await click("API provider");
    await click("Assistant method");
    await click("Codex");

    await waitForText("Codex read the test page.");
    assert.deepEqual(faults, []);
    assert.equal(
      responseCopies.size,
      0,
      "Response copies should be deleted while saved chat items remain available",
    );
    console.log(
      "Assistant browser check passed: programmatic multi-window table reads, approval, cosmetic Page rules, command dispatch, activity, persistence and deletion.",
    );
  } finally {
    fixtureServer.releaseFirstReply();
    await browser?.close();
    await new Promise((resolve) => fixtureServer.server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
