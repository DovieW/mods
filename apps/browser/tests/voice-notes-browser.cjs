const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const google = "https://messages.google.com/web/conversations/test-thread";
const whatsapp = "https://web.whatsapp.com/";
const activation = "Voice note transcripts";

function fixture(googleSite) {
  const style = `<style>
    :root {color-scheme:dark; font: 15px system-ui; color:#e4e6eb; background:#202124}
    body {margin:24px; max-width:530px}
    mws-message-wrapper {display:block; padding:12px 0}
    button {font:inherit; padding:5px 10px}
  </style>`;
  if (googleSite) {
    return (
      style +
      `<mws-message-wrapper data-e2e-message-id="g1"><mws-audio-message-part>
      <audio controls src="/note.wav"></audio></mws-audio-message-part>
      </mws-message-wrapper><mws-message-wrapper>Text only</mws-message-wrapper>`
    );
  }
  return (
    style +
    `<main id="main">
    <div data-id="false_chat_note"><button data-icon="audio-play">Play voice message</button>
      <button aria-haspopup="menu">Message menu</button></div>
    <div data-id="false_chat_other"><button>Other message</button></div>
  </main><script>
    document.querySelector('[aria-haspopup]').addEventListener('click', () => {
      const menu = document.createElement('ul');
      menu.setAttribute('role','menu');
      const row = document.createElement('li');
      const link = document.createElement('a');
      link.setAttribute('role','menuitem');
      link.href = '/note.wav';
      link.download = 'note.wav';
      link.textContent = 'Download';
      row.append(link);
      menu.append(row);
      document.body.append(menu);
    });
  </script>`
  );
}

function note(googleSite) {
  // More than one native frame. The test helper checks the wire byte count.
  const body = Buffer.alloc(230_000, googleSite ? 12 : 31);
  body.write("RIFF", 0);
  body.writeUInt32LE(body.length - 8, 4);
  body.write("WAVEfmt ", 8);
  return body;
}

async function putHelper(root, extensionId) {
  const cache = path.join(root, "host-calls");
  const executable = path.join(root, "fake-helper.cjs");
  await fs.writeFile(
    executable,
    `#!${process.execPath}
const fs = require("node:fs");
let pending = Buffer.alloc(0);
let size = 0;
let received = 0;
function send(reply) {
  const data = Buffer.from(JSON.stringify(reply));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([header, data]));
}
process.stdin.on("data", (value) => {
  pending = Buffer.concat([pending, value]);
  while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32LE()) {
    const end = 4 + pending.readUInt32LE();
    const frame = JSON.parse(pending.subarray(4, end));
    pending = pending.subarray(end);
    if (frame.action === "ai-status") send({ok: true, voiceNoteProtocol: 1});
    else if (frame.action === "voice-note" && frame.protocol === 1 && frame.format === "wav") {
      size = frame.size;
      send({event: "ready"});
    } else if (frame.action === "audio") {
      received += Buffer.from(frame.data, "base64").length;
      send({event: "ready"});
    } else if (frame.action === "finish" && size === received && size > 192 * 1024) {
      fs.appendFileSync(${JSON.stringify(cache)}, "note\\n");
      send({event: "done", text: "Fixture voice transcript"});
    } else send({event:"error", code:"invalid_request"});
  }
});`,
    { mode: 0o700 },
  );
  for (const parent of [
    "profile",
    "config/google-chrome",
    "config/chromium",
    "config/google-chrome-for-testing",
    "config/chromium-for-testing",
    "config/chrome-for-testing",
  ]) {
    const folder = path.join(root, parent, "NativeMessagingHosts");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(
      path.join(folder, "com.doview.browser_mods.json"),
      JSON.stringify({
        name: "com.doview.browser_mods",
        description: "Test helper",
        path: executable,
        type: "stdio",
        allowed_origins: [`chrome-extension://${extensionId}/`],
      }),
    );
  }
  return cache;
}

function findNode(root, predicate) {
  if (predicate(root)) return root;
  for (const child of [...(root.children ?? []), ...(root.shadowRoots ?? [])]) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
}

async function nodeText(page, cdp, text, nodeName = "#text") {
  for (let count = 0; count < 50; count++) {
    const { root } = await cdp.send("DOM.getDocument", {
      depth: -1,
      pierce: true,
    });
    const target = findNode(
      root,
      (node) =>
        node.nodeName === nodeName &&
        (node.nodeValue === text ||
          node.children?.some((child) => child.nodeValue === text)),
    );
    if (target) return target;
    await page.waitForTimeout(100);
  }
  const { root } = await cdp.send("DOM.getDocument", {
    depth: -1,
    pierce: true,
  });
  const panel = findNode(root, (node) =>
    node.shadowRoots?.some((child) => child.shadowRootType === "closed"),
  );
  assert.fail(
    `Expected ${text}. Inline controls: ${JSON.stringify(panel)?.slice(-2200)}`,
  );
}

async function clickShadow(page, cdp, title) {
  const node = await nodeText(page, cdp, title, "BUTTON");
  const {
    model: { content },
  } = await cdp.send("DOM.getBoxModel", { nodeId: node.nodeId });
  await page.mouse.click(
    (content[0] + content[4]) / 2,
    (content[1] + content[5]) / 2,
  );
}

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-voice-notes-"));
  let context;
  try {
    const extension = path.join(root, "extension");
    await fs.cp(
      process.env.SHORTCUTS_TEST_EXTENSION || ".output/chrome-mv3",
      extension,
      { recursive: true },
    );
    const manifestPath = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    assert.ok(manifest.optional_permissions.includes("nativeMessaging"));
    // Model an accepted browser permission prompt in this disposable copy.
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (value) => value !== "nativeMessaging",
    );
    manifest.permissions.push("nativeMessaging");
    manifest.host_permissions = [
      "https://messages.google.com/*",
      "https://web.whatsapp.com/*",
    ];
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    context = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        env: {
          ...process.env,
          XDG_CONFIG_HOME: path.join(root, "config"),
          CHROME_CONFIG_HOME: path.join(root, "config"),
        },
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    context.setDefaultTimeout(8000);
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const extensionId = new URL(worker.url()).hostname;
    const cache = await putHelper(root, extensionId);
    const helper = await worker.evaluate(async () =>
      chrome.runtime
        .sendNativeMessage("com.doview.browser_mods", { action: "ai-status" })
        .catch((error) => error.message),
    );
    assert.deepEqual(helper, { ok: true, voiceNoteProtocol: 1 });

    const g = context.pages()[0];
    const w = await context.newPage();
    await context.route(
      /https:\/\/(messages\.google\.com|web\.whatsapp\.com)\//,
      (route) => {
        const url = new URL(route.request().url());
        const googleSite = url.host === "messages.google.com";
        return route.fulfill(
          url.pathname === "/note.wav"
            ? { contentType: "audio/wav", body: note(googleSite) }
            : { contentType: "text/html", body: fixture(googleSite) },
        );
      },
    );
    await g.goto(google);
    await w.goto(whatsapp);
    const options = await context.newPage();
    await options.goto(
      `chrome-extension://${extensionId}/options.html#${encodeURIComponent(activation)}`,
    );
    await options
      .getByRole("heading", { name: activation, exact: true })
      .waitFor();
    assert.equal(await g.locator("[data-mods-voice-note]").count(), 0);
    assert.equal(await w.locator("[data-mods-voice-note]").count(), 0);
    const googleToggle = options.getByRole("checkbox", {
      name: "Google Messages",
      exact: true,
    });
    const whatsappToggle = options.getByRole("checkbox", {
      name: "WhatsApp Web",
      exact: true,
    });
    await googleToggle.click();
    await g.locator("[data-mods-voice-note]").waitFor();
    await whatsappToggle.click();
    await w.locator("[data-mods-voice-note]").waitFor();
    assert.equal(await g.locator("[data-mods-voice-note]").count(), 1);
    const gCdp = await context.newCDPSession(g);
    const wCdp = await context.newCDPSession(w);
    await g.bringToFront();
    const started = performance.now();
    await clickShadow(g, gCdp, "Transcribe voice note");
    await nodeText(g, gCdp, "Fixture voice transcript");
    console.log(
      `Google Messages note to mock transcript: ${Math.round(performance.now() - started)} ms`,
    );
    await w.bringToFront();
    await w.getByRole("button", { name: "Message menu" }).click();
    await w.getByRole("menuitem", { name: "Transcribe voice note" }).click();
    await nodeText(w, wCdp, "Fixture voice transcript");
    await g.bringToFront();
    await g.reload();
    await g.locator("[data-mods-voice-note]").waitFor();
    await clickShadow(g, gCdp, "Transcribe voice note");
    await nodeText(g, gCdp, "Fixture voice transcript");
    assert.equal(
      (await fs.readFile(cache, "utf8")).trim().split("\n").length,
      2,
    );
    const entries = await worker.evaluate(
      async () =>
        (await chrome.storage.local.get("mods.voiceNotes.transcripts"))[
          "mods.voiceNotes.transcripts"
        ],
    );
    assert.equal(entries.length, 2);
    assert.ok(
      entries.every(
        (entry) =>
          /^[a-f0-9]{64}$/.test(entry.digest) &&
          typeof entry.id === "string" &&
          Object.keys(entry).length === 2,
      ),
    );
    if (process.env.MODS_VOICE_NOTE_SCREENSHOT) {
      await g.screenshot({ path: process.env.MODS_VOICE_NOTE_SCREENSHOT });
      await w.screenshot({
        path: process.env.MODS_VOICE_NOTE_SCREENSHOT.replace(
          /\.png$/,
          "-whatsapp.png",
        ),
      });
    }
    await options.bringToFront();
    await googleToggle.click();
    await g.locator("[data-mods-voice-note]").waitFor({ state: "detached" });
    await options.getByRole("button", { name: "Clear recent cache" }).click();
    await options.getByText("Voice note cache cleared.").waitFor();
    console.log(
      "Packaged Google Messages and WhatsApp voice notes, native framing, local cache and teardown passed.",
    );
  } finally {
    await context?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
