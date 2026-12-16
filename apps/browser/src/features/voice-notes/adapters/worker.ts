import {
  meetingProfile,
  policies,
  saveTranscript,
  savedVoiceText,
  prepareRecording,
} from "../../meeting/public";
import {
  voiceNoteFormat,
  voiceNoteFormats,
  voiceNoteFrameBytes,
  voiceNoteMaxBytes,
  voiceNoteProtocol,
} from "../../../contracts/voice-notes";
import {
  aiError,
  aiHost,
  aiPermission,
  aiRequest,
} from "../../../platform/chrome/ai-helper";
import { isOptionsSender } from "../../../platform/chrome/options-sender";
import { registerOptionalPageLifecycle } from "../../../platform/chrome/optional-page-lifecycle";
import {
  voiceCacheKey,
  voiceEnabled,
  voicePort,
  voiceSettingsKey,
  voiceSite,
  voiceSites,
  type VoiceSite,
} from "./sites";

const scriptId = "browser-mods-voice-notes";
const scriptFile = "voice-notes.js";
const match = (key: VoiceSite) => voiceSites[key].origin + "/*";
const siteKeys: VoiceSite[] = ["whatsapp", "messages"];
type Entry = { digest: string; id: string };

async function reconcile() {
  const matches: string[] = [];
  for (const site of siteKeys) {
    if (!(await voiceEnabled(site))) continue;
    if (
      await chrome.permissions.contains({
        ...((await policies(await meetingProfile())).voice.browserModel
          ? {}
          : aiPermission),
        origins: [match(site)],
      })
    )
      matches.push(match(site));
    else await chrome.storage.local.set({ [voiceSettingsKey(site)]: false });
  }
  const [installed] = await chrome.scripting.getRegisteredContentScripts({
    ids: [scriptId],
  });
  if (installed && !matches.length)
    await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
  else if (matches.length) {
    const registration = {
      id: scriptId,
      matches,
      js: [scriptFile],
      allFrames: false,
      runAt: "document_idle" as const,
    };
    if (!installed)
      await chrome.scripting.registerContentScripts([registration]);
    else if (matches.join() !== installed.matches?.join())
      await chrome.scripting.updateContentScripts([registration]);
  }
  return matches;
}

function entry(value: unknown): value is Entry {
  return (
    !!value &&
    typeof value === "object" &&
    "digest" in value &&
    typeof value.digest === "string" &&
    /^[a-f\d]{64}$/.test(value.digest) &&
    "id" in value &&
    typeof value.id === "string" &&
    /^[a-f0-9-]{36}$/.test(value.id)
  );
}

export function registerVoiceNotes(
  recordOutcome: (ok: boolean) => Promise<void>,
) {
  const queue = registerOptionalPageLifecycle({
    origins: siteKeys.map(match),
    async reconcile() {
      await reconcile();
    },
    onError() {
      console.error("Browser Mods could not update voice note site access.");
    },
  });
  chrome.permissions.onRemoved.addListener(({ permissions }) => {
    if (permissions?.includes("nativeMessaging"))
      void queue(reconcile).catch(() => {});
  });
  let active: chrome.runtime.Port | undefined;
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (
      !isOptionsSender(sender) ||
      !message ||
      typeof message !== "object" ||
      !("type" in message)
    )
      return false;
    if (message.type === "mods.voiceNotes.clear") {
      if (active) {
        respond({ ok: false });
        return false;
      }
      void chrome.storage.local.remove(voiceCacheKey).then(
        () => {
          respond({ ok: true });
        },
        () => {
          respond({ ok: false });
        },
      );
      return true;
    }
    if (message.type !== "mods.voiceNotes.update") return false;
    void queue(async () => {
      const matches = await reconcile();
      if (matches.length) {
        const tabs = await chrome.tabs.query({ url: matches });
        await Promise.all(
          tabs.map(async (tab) => {
            if (tab.id !== undefined && !tab.incognito)
              await chrome.scripting
                .executeScript({
                  target: { tabId: tab.id },
                  files: [scriptFile],
                })
                .catch(() => {});
          }),
        );
      }
    }).then(
      () => {
        respond({ ok: true });
      },
      () => {
        respond({ ok: false });
      },
    );
    return true;
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== voicePort) return;
    const sender = port.sender;
    const site = voiceSite(sender?.url);
    if (
      !sender ||
      !site ||
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      sender.tab?.id === undefined ||
      sender.tab.incognito ||
      sender.origin !== voiceSites[site].origin
    ) {
      port.disconnect();
      return;
    }
    const tabId = sender.tab.id;
    const key: VoiceSite = site;
    if (active) {
      port.postMessage({
        event: "error",
        message: "Wait for the current voice note to finish.",
      });
      port.disconnect();
      return;
    }
    active = port;

    const control = new AbortController();
    let helper: chrome.runtime.Port | undefined;
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    let size = 0;
    let written = 0;
    let format: unknown;
    let phase = "begin";
    const timer = setTimeout(() => {
      fail("Transcription timed out. Try again.");
    }, 90_000);
    const connected = () => active === port;
    function stop() {
      if (!connected()) return;
      active = undefined;
      clearTimeout(timer);
      control.abort();
      helper?.disconnect();
      port.disconnect();
    }
    function fail(message: string) {
      if (!connected()) return;
      void recordOutcome(false);
      port.postMessage({ event: "error", message });
      stop();
    }
    port.onDisconnect.addListener(stop);

    async function allowed() {
      const current = await chrome.tabs.get(tabId).catch(() => undefined);
      return (
        connected() &&
        !!current &&
        current.url === sender?.url &&
        !current.incognito &&
        (await voiceEnabled(key)) &&
        (await chrome.permissions.contains({
          origins: [match(key)],
          ...((await policies(await meetingProfile())).voice.browserModel
            ? {}
            : aiPermission),
        })) &&
        connected()
      );
    }
    async function run(file: Uint8Array<ArrayBuffer>) {
      if (!(await allowed()) || !voiceNoteFormat(format)) {
        fail(
          "Voice note access changed. Reopen the conversation and try again.",
        );
        return;
      }
      const profile = await meetingProfile();
      const { voice } = await policies(profile);
      const originalFormat = format;
      const mime = voiceNoteFormats[format];
      const digest = Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            await new Blob([
              JSON.stringify([
                profile,
                voice.destination,
                voice.audio,
                voice.route,
                voice.browserModel,
              ]),
              file,
            ]).arrayBuffer(),
          ),
        ),
        (value) => value.toString(16).padStart(2, "0"),
      ).join("");
      const data = await chrome.storage.local.get(voiceCacheKey);
      const raw: unknown = data[voiceCacheKey];
      const cache = Array.isArray(raw) ? (raw as unknown[]).filter(entry) : [];
      const previous =
        voice.save && cache.find((record) => record.digest === digest);
      if (!connected()) return;
      if (previous) {
        const text = await savedVoiceText(previous.id, profile, voice);
        if (!(await allowed()) || (await meetingProfile()) !== profile) {
          stop();
          return;
        }
        if (text) {
          void recordOutcome(true);
          port.postMessage({ event: "done", text, saved: true });
          stop();
          return;
        }
      }
      async function finish(text: string) {
        if (!(await allowed())) {
          stop();
          return;
        }
        if ((await meetingProfile()) !== profile || !(await allowed())) {
          stop();
          return;
        }
        const stored = await saveTranscript(
          "voice",
          profile,
          voice,
          text,
          new Blob([file], { type: mime }),
          voiceSites[key].name + " · " + text.slice(0, 72),
          originalFormat,
        ).catch(() => undefined);
        const saved = !voice.save || !text || !!stored;
        if (stored) {
          // The cache points at the single editable transcript and holds no second copy.
          await chrome.storage.local
            .set({
              [voiceCacheKey]: [
                { digest, id: stored },
                ...cache.filter((row) => row.digest !== digest),
              ].slice(0, 100),
            })
            .catch(() => {});
        }
        if (!(await allowed())) return;
        void recordOutcome(true);
        port.postMessage({ event: "done", text, saved });
        stop();
      }
      if (voice.route || voice.browserModel) {
        const transcribe = await prepareRecording(
          profile,
          voice,
          control.signal,
        );
        if (!(await allowed())) {
          stop();
          return;
        }
        const text = await transcribe(new Blob([file], { type: mime }), format);
        await finish(text);
        return;
      }
      const status = await aiRequest({ action: "ai-status" }).catch(
        (error: unknown) => {
          fail(
            error instanceof Error ? error.message : aiError("helper_missing"),
          );
          return undefined;
        },
      );
      if (!connected()) return;
      if (
        status &&
        (!("voiceNoteProtocol" in status) ||
          status.voiceNoteProtocol !== voiceNoteProtocol)
      ) {
        fail(
          "Update the Browser Mods desktop helper to transcribe voice notes.",
        );
        return;
      }
      if (!(await allowed())) {
        stop();
        return;
      }
      const native = chrome.runtime.connectNative(aiHost);
      helper = native;
      let offset = 0;
      let sent = false;
      native.onMessage.addListener((result: unknown) => {
        if (
          !connected() ||
          !result ||
          typeof result !== "object" ||
          !("event" in result)
        )
          return;
        if (result.event === "ready") {
          if (offset === file.length && !sent) {
            sent = true;
            native.postMessage({ action: "finish" });
          } else if (!sent) {
            const chunk = file.subarray(offset, offset + voiceNoteFrameBytes);
            offset += chunk.length;
            let binary = "";
            for (let index = 0; index < chunk.length; index += 8192)
              binary += String.fromCharCode(
                ...chunk.subarray(index, index + 8192),
              );
            native.postMessage({ action: "audio", data: btoa(binary) });
          }
        } else if (result.event === "error") {
          fail(aiError("code" in result ? result.code : undefined));
        } else if (
          result.event === "done" &&
          sent &&
          "text" in result &&
          typeof result.text === "string" &&
          result.text.length <= 16_000
        ) {
          const text = result.text;
          // The host exits immediately after its final response.
          native.onDisconnect.removeListener(onExit);
          void finish(text).catch(() => {
            fail("Couldn’t finish the transcription.");
          });
        }
      });
      function onExit() {
        if (connected()) fail(aiError("helper_missing"));
      }
      native.onDisconnect.addListener(onExit);
      native.postMessage({
        action: "voice-note",
        protocol: voiceNoteProtocol,
        size: file.length,
        format,
      });
    }
    port.onMessage.addListener((message: unknown) => {
      if (
        !connected() ||
        !message ||
        typeof message !== "object" ||
        !("action" in message)
      )
        return;
      if (
        phase === "begin" &&
        message.action === "start" &&
        "size" in message &&
        typeof message.size === "number" &&
        Number.isInteger(message.size) &&
        message.size > 0 &&
        message.size <= voiceNoteMaxBytes &&
        "format" in message &&
        voiceNoteFormat(message.format)
      ) {
        phase = "authorize";
        size = message.size;
        format = message.format;
        void allowed()
          .then((ok) => {
            if (!connected()) return;
            if (!ok) {
              fail(
                "Enable this site under Voice note transcripts in Browser Mods settings.",
              );
              return;
            }
            bytes = new Uint8Array(size);
            phase = "upload";
            port.postMessage({ event: "ready" });
          })
          .catch(() => {
            fail("Couldn’t check voice note access.");
          });
        return;
      }
      if (
        phase === "upload" &&
        bytes &&
        message.action === "audio" &&
        "data" in message &&
        typeof message.data === "string" &&
        message.data.length > 0 &&
        message.data.length <= (voiceNoteFrameBytes / 3) * 4
      ) {
        try {
          const raw = atob(message.data);
          if (!raw.length || written + raw.length > size) throw Error();
          for (let index = 0; index < raw.length; index++)
            bytes[written + index] = raw.charCodeAt(index);
          written += raw.length;
          if (written === size) {
            phase = "transcribe";
            void run(bytes).catch(() => {
              fail("Couldn’t finish the transcription.");
            });
          } else port.postMessage({ event: "ready" });
        } catch {
          fail("Couldn’t read the voice note audio.");
        }
        return;
      }
      fail("The voice note request could not be completed.");
    });
  });
}
