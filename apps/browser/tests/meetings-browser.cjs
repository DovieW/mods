// Exercise the production sidebar and offscreen pipeline in an isolated profile.
// Only the capture sources and loopback provider are synthetic.
const { bundle } = require("./module-harness.cjs");
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
async function until(fn, msg) {
  for (let i = 0; i < 150; i++) {
    const result = await fn();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw Error(msg);
}
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mods-meetings-"));
  const extension = path.join(root, "extension");
  const posts = [];
  const server = http.createServer(async (req, res) => {
    if (req.url === "/v1/audio/transcriptions") {
      const data = [];
      for await (const chunk of req) data.push(chunk);
      posts.push(Buffer.concat(data).includes("RIFF"));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ text: "The deployment is scheduled for Thursday." }),
      );
    } else res.end("<title>Call</title>Fixture");
  });
  let browser;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    await fs.cp(".output/chrome-mv3", extension, { recursive: true });
    const manifestPath = path.join(extension, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    manifest.permissions.push("nativeMessaging");
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (p) => p !== "nativeMessaging",
    );
    manifest.host_permissions = ["<all_urls>"];
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const offscreen = path.join(extension, "offscreen.js");
    await fs.writeFile(
      offscreen,
      `
 const fixtureTimer=globalThis.setTimeout.bind(globalThis);
 globalThis.setTimeout=(cb,ms,...args)=>fixtureTimer(cb,ms===600000?2350:ms,...args);
 const fixtureSend=chrome.runtime.sendMessage.bind(chrome.runtime);
 chrome.runtime.sendMessage=(message,...args)=>{
   if(message?.type==="mods.meeting.finished")globalThis.noInputs=false;
   if(message?.type==="mods.meeting.chunk"&&globalThis.noInputs)return Promise.resolve({ok:true});
   if(message?.type==="mods.meeting.chunk"&&globalThis.fixtureQuiet)message.voiced=false;
   return fixtureSend(message,...args);
 };
 chrome.runtime.onMessage.addListener((m,s,reply)=>{
   if(m?.noInputs){globalThis.noInputs=true;reply(true)}
   if(m?.fixtureQuiet!==undefined){globalThis.fixtureQuiet=m.fixtureQuiet;reply(true)}
 });
 const fixtureFetch=globalThis.fetch;
 globalThis.fetch=async (input,init)=>{
  const url=typeof input==="string"?input:input.url??String(input);
  if(!url.startsWith("https://api.groq.com/"))return fixtureFetch(input,init);
  const req=new Request(input,init);
  if(req.url!=="https://api.groq.com/openai/v1/audio/transcriptions"||req.headers.get("authorization")!=="Bearer fixture-groq")throw Error("Wrong provider request");
  const form=await req.formData();
  if(!form.get("file")?.size)throw Error("Missing audio");
  return Response.json({text:"Groq result for "+form.get("model")});
 };
 const fixtureMic=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
 navigator.mediaDevices.getUserMedia=async constraints=>{
 if(!constraints.video)return fixtureMic(constraints)
 const canvas=document.createElement("canvas")
 canvas.width=640;canvas.height=360
 const ctx=canvas.getContext("2d")
 const stream=canvas.captureStream(10)
 const timer=setInterval(()=>{
  if(!stream.active){clearInterval(timer);return}
  ctx.fillStyle="#096";ctx.fillRect(0,0,640,360)
  ctx.fillStyle="white";ctx.fillText("Synthetic clip "+Date.now(),60,120)
 },50)
 return stream
 };
 ` + (await fs.readFile(offscreen, "utf8")),
    );
    browser = await chromium.launchPersistentContext(
      path.join(root, "profile"),
      {
        channel: "chromium",
        headless: true,
        args: [
          "--use-fake-device-for-media-stream",
          "--use-fake-ui-for-media-stream",
          "--autoplay-policy=no-user-gesture-required",
          "--disable-extensions-except=" + extension,
          "--load-extension=" + extension,
        ],
      },
    );
    browser.setDefaultTimeout(9000);
    const worker =
      browser.serviceWorkers()[0] ??
      (await browser.waitForEvent("serviceworker"));
    const origin = "chrome-extension://" + new URL(worker.url()).host;
    const source = await browser.newPage();
    await source.goto(base);
    const id = await worker.evaluate(async (base) => {
      const id = crypto.randomUUID();
      await chrome.storage.local.set({
        "mods.scriptExplanations.v1": {
          provider: "custom",
          api: "responses",
          base: base + "/v1",
          model: "fixture",
          models: ["fixture"],
        },
      });
      await chrome.storage.session.set({
        "mods.meeting.current": {
          id,
          started: Date.now() - 14400000,
          phase: "complete",
          mode: "chunks",
          source: "tab",
          transcript: "A decision from the previous version.",
        },
      });
      return id;
    }, base);
    const page = await browser.newPage();
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.goto(origin + "/meeting.html");
    await page.getByText("A decision from the previous version.").waitFor();
    const measure = await page.evaluate(async (id) => {
      const db = await new Promise((resolve) => {
        const request = indexedDB.open("mods.meetings.v1");
        request.onsuccess = () => resolve(request.result);
      });
      const tx = db.transaction(["meetings", "passages"], "readwrite");
      const item = await new Promise((resolve) => {
        const request = tx.objectStore("meetings").get(id);
        request.onsuccess = () => resolve(request.result);
      });
      for (let n = 1; n < 2400; n++) {
        tx.objectStore("passages").add({
          meeting: id,
          seq: ++item.count,
          at: n * 6000,
          kind: "speech",
          text:
            "Our team reviewed the milestones and confirmed the next steps for the engineering team. Passage " +
            n,
        });
      }
      tx.objectStore("meetings").put(item);
      await new Promise((resolve) => {
        tx.oncomplete = resolve;
      });
      db.close();
      return item.count;
    }, id);
    assert.equal(measure, 2400);
    const start = Date.now();
    await page.reload();
    await page.getByLabel("Find in transcript").fill("Passage 2397");
    await page.locator(".found mark").waitFor();
    assert.ok((await page.locator(".feed article").count()) <= 100);
    console.log("4h reload and search (ms)", Date.now() - start);
    await button("Rename").click();
    await page.getByLabel("Meeting title").fill("Engineering call");
    await button("Save").click();
    await page.getByText("Engineering call").waitFor();
    await button("Groups").click();
    await page
      .getByLabel("Groups, separated by commas")
      .fill("Product, Design");
    await button("Save").click();
    await page.getByText(/Product · Design/).waitFor();
    const toolSource = bundle(`
 import {z} from "zod";z.config({jitless:true})
 export * from "./src/features/assistant/adapters/meetings"
 export {browserTranscriber} from "./src/features/meeting/adapters/provider"
 export {createTools} from "./src/features/assistant/domain/tools"
 `);
    await page.evaluate(toolSource);
    // Exercise actual browser transcription code with an ephemeral socket fixture.
    const realtimeResult = await page.evaluate(async () => {
      const original = [window.fetch, window.WebSocket];
      const events = [];
      let socket;
      try {
        window.fetch = async () => Response.json({ value: "temporary" });
        window.WebSocket = class {
          bufferedAmount = 0;
          constructor() {
            socket = this;
            queueMicrotask(() => this.onopen());
          }
          send(raw) {
            const value = JSON.parse(raw);
            if (value.type === "session.update")
              queueMicrotask(() => this.emit({ type: "session.updated" }));
          }
          emit(value) {
            this.onmessage({ data: JSON.stringify(value) });
          }
          close() {
            this.onclose();
          }
        };
        const sink = await ModsTest.browserTranscriber(
          { mode: "realtime", realtimeModel: "test" },
          {
            text: (text, draft) => {
              if (text) events.push([text, draft]);
            },
            gap: () => events.push("gap"),
            fail: (message) => events.push(message),
          },
          "personal",
        );
        const pcm = btoa("ab".repeat(4800));
        const event = (type, item_id, props) =>
          socket.emit({ type, item_id, ...props });
        sink.audio(pcm);
        event("conversation.item.input_audio_transcription.delta", "a", {
          delta: "Early",
        });
        sink.flush();
        event("input_audio_buffer.committed", "a");
        sink.audio(pcm);
        sink.flush();
        event("input_audio_buffer.committed", "b");
        event("conversation.item.input_audio_transcription.completed", "b", {
          transcript: "Second",
        });
        const stopping = sink.stop(true);
        event("conversation.item.input_audio_transcription.completed", "a", {
          transcript: "First",
        });
        await stopping;
        return events;
      } finally {
        [window.fetch, window.WebSocket] = original;
      }
    });
    assert.deepEqual(realtimeResult[0], ["Early", true]);
    assert.deepEqual(
      realtimeResult.filter((e) => e[1] === false),
      [
        ["First", false],
        ["Second", false],
      ],
    );
    const check = await page.evaluate(async (id) => {
      const call = async (link) => {
        const tools = ModsTest.createTools();
        ModsTest.addMeetingTools(tools, link);
        return tools
          .get("meeting_transcript")
          .run(
            { query: null, startSeconds: null, endSeconds: null },
            { signal: new AbortController().signal },
          );
      };
      const link = { id, profile: "personal", title: "Engineering call" };
      return [
        await call(link),
        await call({ ...link, profile: "other" }),
        await call(),
        await ModsTest.liveQuestion("What did I miss?"),
      ];
    }, id);
    assert.equal(check[0].data.id, id);
    assert.ok(check[0].data.more);
    assert.equal(check[0].data.passages.length, 120);
    assert.equal(check[0].data.passages.at(-1).time, "03:59:54");
    assert.equal(check[1].ok, false);
    assert.equal(check[2].ok, false);
    assert.ok(!check[3]);
    await button("Open in sidebar").click();
    const cdp = await browser.newCDPSession(source);
    const target = await until(async () => {
      const { targetInfos } = await cdp.send("Target.getTargets");
      return targetInfos.find(
        (info) => info.url === origin + "/assistant.html?view=meeting",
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
        awaitPromise: true,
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
    async function shot(name) {
      if (!process.env.MODS_MEETINGS_SCREENSHOTS) return;
      const dir = process.env.MODS_MEETINGS_SCREENSHOTS;
      await fs.mkdir(dir, { recursive: true });
      const png = await send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      await fs.writeFile(
        path.join(dir, name + ".png"),
        Buffer.from(png.data, "base64"),
      );
    }
    await send("Emulation.setDeviceMetricsOverride", {
      width: 360,
      height: 760,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const has = (text) =>
      until(
        () =>
          evaluate(
            "document.body?.innerText.includes(" + JSON.stringify(text) + ")",
          ),
        "Missing " + text,
      );
    const tap = async (label) => {
      await has(label);
      await evaluate(
        "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===" +
          JSON.stringify(label) +
          ").click()",
      );
    };
    await has("Ask AI");
    assert.equal(
      (await evaluate('chrome.runtime.sendMessage({type:"mods.meeting.view"})'))
        .ok,
      true,
    );
    assert.ok(
      await evaluate(
        'document.querySelector(".meetings h1").offsetHeight < 45',
      ),
    );
    await shot("history");
    await tap("Ask AI");
    await tap("Catch me up");
    await has(id);
    await until(
      () =>
        evaluate(
          'document.querySelector("textarea")?.value.includes("last five minutes")',
        ),
      "Missing editable prompt",
    );
    assert.equal(posts.length, 0);
    await shot("ask");
    await tap("View Meeting");
    await has("Ask AI");
    const fake = await browser.newPage();
    await fake.goto(origin + "/assistant.html?view=meeting");
    assert.equal(
      (await fake.evaluate(() =>
        chrome.runtime
          .sendMessage({ type: "mods.meeting.view" })
          .catch(() => null),
      )) ?? null,
      null,
    );
    await fake.close();
    await page.bringToFront();
    await button("New meeting").click();
    await page.getByLabel("Search meetings").fill("Passage 2397");
    await page.locator(".history-row button").click();
    await page.getByText(/Passage 2397/).waitFor();
    await button("New meeting").click();
    const saving = page.getByText("Transcription accounts and history", {
      exact: true,
    });
    await saving.click();
    const kind = page.getByLabel("Save settings for");
    await kind.selectOption("dictation");
    const keep = page.getByLabel("Keep original audio");
    assert.equal(await keep.isChecked(), true);
    await kind.selectOption("voice");
    assert.equal(await keep.isChecked(), false);
    await kind.selectOption("file");
    assert.equal(await keep.isChecked(), false);
    if (process.env.MODS_MEETINGS_SCREENSHOTS) {
      const before = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 820 });
      await page.screenshot({
        path: path.join(process.env.MODS_MEETINGS_SCREENSHOTS, "saving.png"),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      if (before) await page.setViewportSize(before);
    }
    await saving.click();
    await page.getByLabel("Audio source").selectOption("microphone");
    await tap("Meetings");
    await has("Start meeting");
    await shot("setup");
    await button("Start meeting").click();
    try {
      await button("Pause").waitFor();
      await page
        .getByText("The deployment is scheduled for Thursday.")
        .first()
        .waitFor({ timeout: 12500 });
    } catch (e) {
      console.log(await page.locator("body").innerText());
      throw e;
    }
    assert.ok(posts.length && posts.every(Boolean));
    await has("The deployment is scheduled for Thursday.");
    await shot("live");
    await page.evaluate(toolSource);
    const live = await page.evaluate(async () => [
      await ModsTest.liveQuestion("What did I miss?"),
      await ModsTest.liveQuestion("Which tabs are open?"),
    ]);
    assert.ok(live[0]?.id && live[0].id !== id && !live[1]);
    await source.bringToFront();
    await tap("Screenshot");
    await page.locator(".feed img").waitFor();
    await page.bringToFront();
    await button("Mute mic").click();
    await button("Unmute mic").click();
    await button("Pause").click();
    await button("Resume").click();
    const visual = (kind) =>
      page.evaluate(async (kind) => {
        const { id } = (
          await chrome.storage.session.get("mods.meeting.current")
        )["mods.meeting.current"];
        return chrome.runtime.sendMessage({
          type: "mods.meeting.visual",
          id,
          kind,
          streamId: "fixture",
        });
      }, kind);
    assert.deepEqual(await visual("clip"), { ok: true });
    await page.waitForTimeout(1100);
    await page.getByRole("button", { name: /Stop clip/ }).click();
    await page.locator("video").waitFor();
    await page.locator(".feed img").waitFor();
    await button("Stop recording").click();
    await page.getByText(/Meeting ended/).waitFor();
    await page.reload();
    await page.locator("video").waitFor();
    await page.waitForFunction(
      () => document.querySelector("video")?.readyState >= 1,
    );
    assert.equal(
      await page
        .locator("video")
        .evaluate((v) => v.webkitAudioDecodedByteCount),
      0,
    );
    await page.getByLabel("Note", { exact: true }).fill("Check this slide");
    await button("Add").click();
    await page.getByText("Check this slide", { exact: true }).waitFor();
    await page.evaluate(toolSource);
    const frame = await page.evaluate(async (link) => {
      const db = await new Promise((resolve) => {
        const request = indexedDB.open("mods.meetings.v1");
        request.onsuccess = () => resolve(request.result);
      });
      const parts = await new Promise((resolve) => {
        const request = db
          .transaction("passages")
          .objectStore("passages")
          .getAll();
        request.onsuccess = () => resolve(request.result);
      });
      const call = async (ref) => {
        const tools = ModsTest.createTools();
        ModsTest.addMeetingTools(tools, ref);
        return tools
          .get("meeting_capture")
          .run({ seconds: 0 }, { signal: new AbortController().signal });
      };
      const image = parts.find((p) => p.kind === "image"),
        clip = parts.find((p) => p.kind === "clip");
      const attached = await call({ ...link, file: image.file });
      return {
        image: image.size,
        clip: clip.size,
        url: attached.imageUrl?.slice(0, 23),
        denied: !(await call(link)).ok,
      };
    }, live[0]);
    console.log("Saved bytes", frame.image, frame.clip);
    assert.equal(frame.url, "data:image/jpeg;base64,");
    assert.ok(frame.denied);
    await button("Archive").click();
    await button("Restore").waitFor();
    await button("Library").click();
    await page.getByLabel("Archive filter").selectOption("archived");
    await page.getByRole("checkbox", { name: /Select Meeting/ }).check();
    page.once("dialog", (d) => d.accept());
    await button("Delete").click();
    await page.getByText("No matching Meetings.").waitFor();
    const counts = await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const request = indexedDB.open("mods.meetings.v1");
        request.onsuccess = () => resolve(request.result);
      });
      return Promise.all(
        ["meetings", "passages", "files"].map(
          (name) =>
            new Promise((resolve) => {
              const request = db.transaction(name).objectStore(name).count();
              request.onsuccess = () => resolve(request.result);
            }),
        ),
      );
    });
    assert.deepEqual(counts, [1, 2400, 0]);
    assert.equal(
      await worker.evaluate(
        async () =>
          !!(await chrome.storage.session.get("mods.meeting.current"))[
            "mods.meeting.current"
          ],
      ),
      false,
    );
    // Scope all native sends to this worker in the disposable profile.
    await worker.evaluate(() => {
      globalThis.fixtureStarts = [];
      const original = globalThis.setTimeout.bind(globalThis);
      globalThis.setTimeout = (cb, ms, ...rest) =>
        original(cb, ms === 600000 ? 2500 : ms, ...rest);
      const now = Date.now;
      globalThis.fixtureClock = 0;
      Date.now = () => now() + globalThis.fixtureClock;

      chrome.runtime.connectNative = (name) => {
        if (name !== "app.kol.meetings") throw Error("Wrong host");
        let reply,
          first = true;
        return {
          onMessage: {
            addListener(fn) {
              reply = fn;
            },
          },
          onDisconnect: { addListener() {} },
          disconnect() {},
          postMessage(m) {
            if (m.action === "meeting-session") {
              globalThis.fixtureStarts.push(m);
              queueMicrotask(() => reply({ event: "started" }));
            } else if (m.action === "audio" && first) {
              first = false;
              reply({ event: "draft", text: "Kol draft" });
              reply({ event: "transcript", text: "Saved by Kol" });
            } else if (m.action === "stop")
              queueMicrotask(() => reply({ event: "done" }));
          },
        };
      };
    });
    const { stopWorker } = require("./browser-worker.cjs");
    async function silence() {
      await worker.evaluate(async () => {
        await chrome.runtime.sendMessage({ fixtureQuiet: true });
        globalThis.fixtureClock += 300500;
      });
      await button("Resume").waitFor();
      await page.getByText(/Paused after silence/).waitFor();
      await worker.evaluate(() =>
        chrome.runtime.sendMessage({ fixtureQuiet: false }),
      );
    }
    const selectModel = async (model) => {
      await page.getByLabel("Audio source").selectOption("microphone");
      await page.getByLabel("Transcribe with").selectOption(model);
    };
    const finish = async () => {
      await button("Stop recording").click();
      await page.getByText(/Meeting ended/).waitFor();
      await button("New meeting").click();
    };
    try {
      for (const model of ["whisper-large-v3-turbo", "whisper-large-v3"]) {
        await selectModel(model);
        if (model.endsWith("turbo")) {
          await page.getByLabel("Groq API key").fill("fixture-groq");
          await button("Save key").click();
        }
        await button("Remove key").waitFor();
        await button("Start meeting").click();
        await button("Pause").waitFor();
        await page
          .getByText("Groq result for " + model, { exact: true })
          .first()
          .waitFor({ timeout: 12000 });
        await finish();
      }
      await selectModel("whisper-large-v3");
      await button("Remove key").click();
      await button("Save key").waitFor();
      for (const model of [
        "nova-3",
        "assemblyai-stt-3-7-realtime",
        "mods:whisper-large-v3-turbo",
        "mods:whisper-large-v3",
        "scribe_v3_live",
      ]) {
        await selectModel(model);
        assert.equal(await page.locator("input[type=password]").count(), 0);
        await button("Start meeting").click();
        await page.getByText("Saved by Kol", { exact: true }).first().waitFor();
        if (model === "nova-3") {
          await silence();
          await button("Resume").click();
          await button("Pause").waitFor();
        }
        const opened = await worker.evaluate(() =>
          globalThis.fixtureStarts.at(-1),
        );
        assert.deepEqual(opened, {
          action: "meeting-session",
          model,
          protocol: 1,
          chunkSeconds: 6,
          overlapSeconds: 0,
        });
        if (model === "scribe_v3_live") {
          await silence();
          // A paused tab with no microphone sends no more audio to wake the
          // worker. Only the offscreen timer survives a forced worker stop.
          await worker.evaluate(() =>
            chrome.runtime.sendMessage({ noInputs: true }),
          );
          const sleeper = await stopWorker(browser, page, new URL(origin).host);
          try {
            await page.getByText(/Meeting ended/).waitFor({ timeout: 10000 });
            assert.equal(
              await page.getByText(/meeting connection closed/).count(),
              0,
            );
            await page
              .getByText("Saved by Kol", { exact: true })
              .first()
              .waitFor();
          } finally {
            await sleeper.close();
          }
          await button("New meeting").click();
        } else await finish();
      }
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(0, 620));
      throw e;
    }
    await selectModel("browser");
    await page.getByLabel("Audio source").selectOption("microphone");
    await button("Start meeting").click();
    await button("Pause").waitFor();
    await page.getByLabel("Note", { exact: true }).fill("Before interruption");
    await button("Add").click();
    await page.getByText("Before interruption", { exact: true }).waitFor();
    const stopped = await stopWorker(browser, page, new URL(origin).host);
    try {
      await page
        .getByText(/meeting connection closed/)
        .first()
        .waitFor();
      await page.getByText(/Meeting ended/).waitFor();
      await page.reload();
      await page.getByText("Before interruption", { exact: true }).waitFor();
    } finally {
      await stopped.close();
    }
    await button("New meeting").click();
    await page.getByText("Transcribe a file", { exact: true }).click();
    await page.getByLabel("Recording file").setInputFiles({
      name: "Standup.wav",
      mimeType: "audio/wav",
      buffer: Buffer.from("RIFF0000WAVE"),
    });
    await button("Transcribe file").click();
    await until(
      async () => (await page.getByLabel("File transcript").count()) > 0,
      "File transcription failed",
    );
    assert.equal(
      await page.getByLabel("File transcript").inputValue(),
      "The deployment is scheduled for Thursday.",
    );
    await page.getByLabel("Select Standup.wav", { exact: true }).waitFor();
    console.log(
      "Meetings sidebar, migration, capture, transcription, search and deletion passed.",
    );
  } finally {
    await browser?.close();
    server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
