import type { MeetingPreferences } from "../../../contracts/meeting";
import {
  speechOrigin,
  speechModels,
  type SpeechModel,
} from "../../../contracts/meeting-services";
import { desktopSession, type Route } from "./desktop";
import { readSpeechKey } from "./credentials";
import type { AudioSink, Events } from "./provider";

// MV3 workers cannot lazy-load modules. The capture document loads the
// selected SDK and owns it for the lifetime of this authenticated port.
export async function serviceSink(
  id: string,
  model: SpeechModel,
  prefs: MeetingPreferences,
  events: Events,
  profile: string,
  signal: AbortSignal,
  open: () => Promise<unknown>,
  route?: Route,
): Promise<AudioSink> {
  const service = speechModels[model];
  if (
    !route &&
    !(await chrome.permissions.contains({ origins: [speechOrigin(model)] }))
  )
    throw Error("Allow access to " + service.provider + " in Meetings.");
  const key = route
    ? await desktopSession(route)
    : await readSpeechKey(profile, model);
  if (!key) throw Error("Save a " + service.provider + " API key in Meetings.");
  signal.throwIfAborted();
  const ready = Promise.withResolvers<chrome.runtime.Port>();
  const done = Promise.withResolvers<undefined>();
  let channel: chrome.runtime.Port | undefined;
  let closed = false,
    started = false,
    queued = 0;
  const fail = () => {
    const message =
      service.provider +
      " transcription failed. Check the connection, API key and model access.";
    if (!started) ready.reject(Error(message));
    else if (!closed) events.fail(message);
    done.resolve(undefined);
  };
  function accept(port: chrome.runtime.Port) {
    const sender = port.sender;
    if (
      channel ||
      port.name !== "mods.meeting." + id ||
      sender?.id !== chrome.runtime.id ||
      sender.tab ||
      sender.url !== chrome.runtime.getURL("offscreen.html")
    )
      return;
    channel = port;
    port.onDisconnect.addListener(fail);
    port.onMessage.addListener(
      (data: {
        type: string;
        text?: string;
        partial?: boolean;
        at?: number;
      }) => {
        if (closed) return;
        switch (data.type) {
          case "ready":
            ready.resolve(port);
            break;
          case "ack":
            queued--;
            break;
          case "text":
            if (typeof data.text === "string")
              events.text(data.text, !!data.partial, data.at);
            break;
          case "done":
            done.resolve(undefined);
            break;
          case "error":
            fail();
            break;
        }
      },
    );
    port.postMessage({ type: "open", model, prefs, key, temporary: !!route });
  }
  const close = () => {
    closed = true;
    channel?.disconnect();
    done.resolve(undefined);
  };
  chrome.runtime.onConnect.addListener(accept);
  signal.addEventListener("abort", fail, { once: true });
  const timer = setTimeout(fail, 14000);
  try {
    const [port] = await Promise.all([ready.promise, open()]);
    started = true;
    return {
      audio(pcm) {
        if (++queued > 80) throw Error("Transcription fell behind.");
        port.postMessage({ type: "audio", pcm });
      },
      flush() {
        port.postMessage({ type: "flush" });
      },
      async stop(flush) {
        port.postMessage({ type: "stop", flush });
        await done.promise;
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  } finally {
    clearTimeout(timer);
    chrome.runtime.onConnect.removeListener(accept);
    signal.removeEventListener("abort", fail);
  }
}
