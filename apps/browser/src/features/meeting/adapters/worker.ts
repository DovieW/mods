import * as drafts from "./local";
import {
  captureOptions,
  meetingKey,
  meetingNotes,
  type MeetingState,
  type CaptureOptions,
  type MeetingPreferences,
} from "../../../contracts/meeting";
import {
  meetingPcmFrame,
  meetingProtocol,
} from "../../../contracts/meeting-audio";
import {
  aiError,
  aiHost,
  aiPermission,
  aiRequest,
} from "../../../platform/chrome/ai-helper";
import { isAssistantPanel } from "../../../platform/chrome/side-panel";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type { OffscreenClient } from "../../../platform/chrome/offscreen";
import { meetingTabMenu } from "./menu";
import { readMeeting, readMeetingPreferences, meetingProfile } from "./storage";
import {
  appendPassage,
  createRecord,
  editRecord,
  getRecord,
  passages,
  removeRecord,
} from "./library";
import {
  isSpeechModel,
  speechModels,
  type SpeechModel,
} from "../../../contracts/meeting-services";
import { batchRoute, verifyRoute, desktopBatch } from "./desktop";
import { chunkSink } from "./chunks";
import { wave } from "../domain/audio";
import { policies } from "./policy";
import { serviceSink } from "./service";
import { browserTranscriber, type Events, type AudioSink } from "./provider";

const issueKey = "mods.meeting.issue";
type Capture = {
  id: string;
  failure?: string;
  profile: string;
  started: number;
  owner?: MeetingState["owner"];
  sink?: AudioSink;
  limit?: ReturnType<typeof setTimeout>;
  safeTimer?: ReturnType<typeof setTimeout> | undefined;
  silentSince: number;
  silence: number;
  grace: number;
  changing?: boolean;
  reopen?: () => Promise<AudioSink>;
  loopback: boolean;
  stopping: boolean;
  paused: boolean;
  finished: boolean;
  ready: boolean;
  cancel: AbortController;
};
async function nativeTranscriber(
  prefs: MeetingPreferences,
  loopback: boolean,
  events: Events,
  signal: AbortSignal,
  kol?: SpeechModel,
): Promise<AudioSink> {
  const port = chrome.runtime.connectNative(kol ? "app.kol.meetings" : aiHost);
  let completed = false;
  const unavailable = kol
    ? "Couldn’t connect to Kol. Run transcribe meetings register and check provider access."
    : "Desktop Mods disconnected.";
  const start = Promise.withResolvers<undefined>(),
    end = Promise.withResolvers<undefined>();
  const close = () => {
    completed = true;
    signal.removeEventListener("abort", close);
    port.disconnect();
    end.resolve(undefined);
    start.reject(Error(unavailable));
  };
  signal.addEventListener("abort", close, { once: true });
  const timer = setTimeout(close, 15000);
  port.onMessage.addListener((m: unknown) => {
    if (!m || typeof m !== "object" || !("event" in m)) return;
    if (m.event === "started") start.resolve(undefined);
    else if (m.event === "done") {
      completed = true;
      end.resolve(undefined);
    } else if (m.event === "gap") events.gap();
    else if (m.event === "error") {
      const message = kol
        ? "Kol transcription failed. Check the selected provider and any Desktop Mods grant."
        : aiError("code" in m ? m.code : "");
      start.reject(Error(message));
      events.fail(message);
      end.resolve(undefined);
    } else if (
      (m.event === "transcript" || m.event === "draft") &&
      "text" in m &&
      typeof m.text === "string" &&
      m.text.length <= 16000
    )
      events.text(
        m.text,
        m.event === "draft",
        "at" in m && typeof m.at === "number" && Number.isFinite(m.at)
          ? m.at
          : undefined,
      );
  });
  port.onDisconnect.addListener(() => {
    const disconnected = chrome.runtime.lastError;
    if (!signal.aborted && !completed) {
      events.fail(
        kol
          ? unavailable
          : aiError(disconnected ? "helper_missing" : "meeting_lost"),
      );
      close();
    }
  });
  port.postMessage(
    kol
      ? {
          action: "meeting-session",
          protocol: 1,
          model: kol,
          chunkSeconds: prefs.chunkSeconds,
          overlapSeconds: prefs.overlapSeconds,
        }
      : {
          action: "meeting-session",
          protocol: meetingProtocol,
          source: loopback ? "desktop" : "tab",
          preferences: prefs,
        },
  );
  await start.promise
    .catch((error: unknown) => {
      close();
      throw error;
    })
    .finally(() => {
      clearTimeout(timer);
    });
  return {
    audio: (pcm) => {
      port.postMessage({ action: "audio", pcm });
    },
    flush: () => {
      if (kol || prefs.mode === "chunks") port.postMessage({ action: "flush" });
    },
    async stop(flush) {
      if (completed) return;
      port.postMessage({ action: "stop", flush });
      await end.promise;
    },
    close,
  };
}
function capturePaused(s: Capture) {
  return s.paused;
}
function isStopping(s: Capture) {
  return s.stopping;
}
export function registerMeeting(
  api: BrowserPort,
  offscreen: OffscreenClient,
  recordOutcome: (ok: boolean) => Promise<void>,
) {
  const page = api.runtime.getURL("meeting.html"),
    audioPage = api.runtime.getURL("offscreen.html");
  let capture: Capture | undefined,
    beginning = false;
  let pending = Promise.resolve<unknown>(undefined);
  function queue<T>(run: () => Promise<T>) {
    const next = pending.then(run);
    pending = next.catch(() => undefined);
    return next;
  }
  function change(id: string, patch: Partial<MeetingState>) {
    return queue(async () => {
      const state = await readMeeting();
      if (state?.id === id)
        await api.storage.session.set({ [meetingKey]: { ...state, ...patch } });
    });
  }
  async function reconcile(autoFinished?: string) {
    await queue(async () => {
      const current = await readMeeting();
      const profile = await meetingProfile();
      if (current && !current.profile) {
        await createRecord(current, profile);
        await api.storage.session.set({
          [meetingKey]: { ...current, profile, transcript: "" },
        });
      }
      if (
        current &&
        current.phase !== "complete" &&
        capture?.id !== current.id
      ) {
        await offscreen
          .send("meeting-stop", { id: current.id, flush: false }, false)
          .catch(() => {});
        const failure =
          current.id === autoFinished &&
          current.phase === "paused" &&
          current.safeEnd
            ? undefined
            : aiError("meeting_lost");
        await drafts.editRecord(current.id, current.profile ?? profile, {
          ended: Date.now(),
          failure,
        });
        await api.storage.session.set({
          [meetingKey]: {
            ...current,
            profile: current.profile ?? profile,
            transcript: "",
            phase: "complete",
            draft: undefined,
            failure,
            clip: undefined,
          },
        });
      }
      for (const item of await drafts.listMeetings(profile)) {
        if (!item.ended && item.id !== capture?.id && item.id !== current?.id)
          await drafts.editRecord(item.id, profile, {
            ended: Date.now(),
            failure: aiError("meeting_lost"),
          });
      }
    });
  }
  async function off(
    type: string,
    data: Record<string, unknown>,
    create = false,
  ) {
    const result: unknown = await offscreen.send(
      "meeting-" + type,
      data,
      create,
    );
    if (
      !result ||
      typeof result !== "object" ||
      !("ok" in result) ||
      !result.ok
    )
      throw Error(
        result &&
          typeof result === "object" &&
          "error" in result &&
          typeof result.error === "string"
          ? result.error
          : aiError("capture_failed"),
      );
    return result;
  }
  async function stop(
    s: Capture,
    flush = true,
    failure?: string,
    timedOut = false,
  ) {
    if (s.stopping) return;
    s.stopping = true;
    clearTimeout(s.limit);
    clearTimeout(s.safeTimer);
    await change(s.id, { phase: "finishing", timedOut }).catch(() => {});
    const timeout = Promise.withResolvers<undefined>();
    const timer = setTimeout(() => {
      failure = "Finishing timed out. Saved passages are available.";
      timeout.resolve(undefined);
    }, 60000);
    try {
      await Promise.race([
        timeout.promise,
        (async () => {
          await offscreen.send("meeting-stop", { id: s.id, flush }, false);
          await s.sink?.stop(flush);
        })(),
      ]);
    } catch {
      failure ??= aiError("meeting_lost");
    } finally {
      clearTimeout(timer);
      failure ??= s.failure;
      s.finished = true;
      s.cancel.abort();
      s.sink?.close();
      await queue(async () => {
        await editRecord(s.id, s.profile, { ended: Date.now(), failure }).catch(
          () => {
            failure =
              "Couldn’t finish saving. Check the library for a recovery draft.";
          },
        );
        const state = await readMeeting();
        if (state?.id === s.id)
          await api.storage.session.set({
            [meetingKey]: {
              ...state,
              phase: "complete",
              clip: undefined,
              draft: undefined,
              failure: failure?.slice(0, 400),
            },
          });
      }).finally(() => {
        if (capture === s) capture = undefined;
      });
      await recordOutcome(!failure);
    }
  }
  async function pauseMeeting(s: Capture, automatic: boolean) {
    if (s.loopback) throw Error("Pause requires browser capture.");
    if (s.changing || s.stopping) return;
    const paused = !s.paused;
    s.changing = true;
    try {
      if (!paused && s.reopen) {
        const next = await s.reopen();
        if (isStopping(s)) {
          next.close();
          return;
        }
        s.sink = next;
      }
      await off("pause", {
        id: s.id,
        paused,
        graceMs: automatic ? s.grace : undefined,
      });
      if (isStopping(s)) return;
      s.paused = paused;
      clearTimeout(s.safeTimer);
      s.silentSince = Date.now();
      const safeEnd = automatic ? Date.now() + s.grace : undefined;
      if (automatic)
        s.safeTimer = setTimeout(() => {
          void stop(s, true).catch(() => {});
        }, s.grace);
      if (paused) {
        if (s.reopen) {
          await s.sink?.stop(true);
          s.sink?.close();
          delete s.sink;
        } else s.sink?.flush();
      }
      if (isStopping(s)) return;
      await change(s.id, {
        phase: paused ? "paused" : "recording",
        clip: undefined,
        safeEnd,
        draft: undefined,
      });
      const revision = await appendPassage(s.id, s.profile, {
        kind: "gap",
        text: automatic
          ? "Safe Stop paused after silence"
          : paused
            ? "Paused"
            : "Resumed",
        at: Date.now() - s.started,
      });
      await change(s.id, { revision });
    } finally {
      s.changing = false;
    }
  }
  async function begin(options: CaptureOptions) {
    if (capture || beginning) throw Error("A Meeting is already running.");
    beginning = true;
    let session: Capture | undefined;
    try {
      const { engine, mic, source, speechModel, loopback = false } = options;
      if (speechModel && engine !== "browser")
        throw Error("Select browser capture for this model.");
      if (loopback && (engine !== "native" || source !== "desktop" || mic))
        throw Error("Select desktop output only for native loopback.");
      if (source === "microphone" && !mic) throw Error("Select a microphone.");
      let owner: MeetingState["owner"],
        streamId = options.streamId;
      const [prefs, profile] = await Promise.all([
        readMeetingPreferences(),
        meetingProfile(),
      ]);
      const savedRoute = (await policies(profile)).meeting.route;
      if (JSON.stringify(savedRoute) !== JSON.stringify(options.desktopRoute))
        throw Error("Transcription account changed. Reopen Meetings.");
      const route = savedRoute ? await verifyRoute(savedRoute) : undefined;
      if (route && (engine !== "browser" || speechModel || loopback))
        throw Error("Check your transcription account.");
      const kol =
        speechModel && !speechModels[speechModel].direct
          ? speechModel
          : undefined;
      if (kol && !(await api.permissions.contains(aiPermission)))
        throw Error("Allow native messaging for Kol.");
      if (engine === "native") {
        if (prefs.mode === "chunks" && prefs.chunkSeconds > 60)
          throw Error(
            "Desktop Mods accepts chunks up to 60 seconds. Choose a shorter batch or a browser model.",
          );
        if (!(await api.permissions.contains(aiPermission)))
          throw Error("Allow Desktop Mods access.");
        const status = await aiRequest({ action: "ai-status" });
        if (
          !("meetingProtocol" in status) ||
          status.meetingProtocol !== meetingProtocol
        )
          throw Error(aiError("helper_missing"));
        if (loopback && !("desktop" in status && status.desktop === true))
          throw Error(aiError("desktop_audio_unavailable"));
      }
      if (source === "tab" && !streamId && options.target !== undefined) {
        const tab = await api.tabs.get(options.target);
        if (
          !tab.active ||
          tab.pendingUrl ||
          tab.incognito ||
          !/^https?:/.test(tab.url)
        )
          throw Error("Select a regular browser tab first.");
        owner = { id: tab.id, url: tab.url };
        try {
          streamId = await api.tabCapture.getMediaStreamId({
            targetTabId: tab.id,
          });
        } catch {
          throw Error(
            "Use Choose tab, or invoke Browser Mods on the call tab and try again.",
          );
        }
        const check = await api.tabs.get(tab.id);
        if (check.pendingUrl || check.url !== owner.url || !check.active)
          throw Error(aiError("capture_changed"));
      }
      if (!loopback && source !== "microphone" && !streamId)
        throw Error("Choose an audio source.");
      const id = crypto.randomUUID(),
        started = Date.now();
      const initial: MeetingState = {
        id,
        started,
        source,
        engine,
        profile,
        mic,
        loopback,
        phase: "starting",
        mode: route
          ? batchRoute(route)
            ? "chunks"
            : "realtime"
          : speechModel
            ? speechModels[speechModel].mode
            : prefs.mode,
        transcript: "",
        owner,
      };
      const s: Capture = {
        id,
        started,
        profile,
        owner,
        loopback,
        stopping: false,
        finished: false,
        ready: false,
        silentSince: Date.now(),
        silence: (prefs.silenceMinutes ?? 5) * 60000,
        grace: (prefs.pauseMinutes ?? 10) * 60000,
        paused: false,
        cancel: new AbortController(),
      };
      await queue(async () => {
        const previous = await readMeeting();
        if (previous && previous.phase !== "complete")
          throw Error("Open Meetings to recover the previous session.");
        if (previous && !previous.profile)
          await createRecord(previous, profile);
        await createRecord(initial, profile);
        session = capture = s;
        await api.storage.session.remove(issueKey);
        await api.storage.session.set({ [meetingKey]: initial });
      });
      let draftTimer: ReturnType<typeof setTimeout> | undefined,
        draft = "";
      function fail(reason: string) {
        if (s.stopping) s.failure ??= reason;
        else void stop(s, false, reason).catch(() => {});
      }
      function save(text: string, kind: "speech" | "gap", time = Date.now()) {
        if (!text.trim() || s.finished) return;
        void queue(async () => {
          const seq = await appendPassage(id, profile, {
            text: text.trim(),
            kind,
            at: Math.max(0, time - started),
          });
          const current = await readMeeting();
          if (current?.id === id)
            await api.storage.session.set({
              [meetingKey]: { ...current, revision: seq, draft: "" },
            });
        }).catch(() => {
          fail("Couldn’t save transcript. Check available disk space.");
        });
      }
      // Native loopback supplies text, with no raw samples to inspect or pause.
      // Give it both inactivity intervals before finishing automatically.
      function desktopActivity() {
        if (!s.loopback || !s.silence || s.stopping) return;
        clearTimeout(s.safeTimer);
        s.safeTimer = setTimeout(() => {
          void stop(s, true, undefined, true).catch(() => {});
        }, s.silence + s.grace);
      }
      const events: Events = {
        fail,
        gap: () => {
          save("Audio interrupted. Reconnecting…", "gap");
        },
        text(text, partial, time) {
          if (s.finished) return;
          if (text.trim()) desktopActivity();
          if (!partial) {
            clearTimeout(draftTimer);
            draftTimer = undefined;
            save(text, "speech", time);
            return;
          }
          draft = text;
          draftTimer ??= setTimeout(() => {
            draftTimer = undefined;
            if (!s.finished)
              void change(id, { draft }).catch(() => {
                fail("Couldn’t update transcript.");
              });
          }, 200);
        },
      };
      // Consume short-lived capture grants before opening a network session.
      const early: string[] = [];
      s.sink = {
        audio(pcm) {
          if (early.length >= 80)
            throw Error("Transcription took too long to start.");
          early.push(pcm);
        },
        flush() {},
        stop: () => Promise.resolve(undefined),
        close() {},
      };
      if (!loopback)
        await off(
          "start",
          { id, streamId, mic, display: !!options.streamId, source },
          true,
        );
      if (s.stopping) {
        await offscreen.send("meeting-stop", { id, flush: false }, false);
        return;
      }
      const connectKol = () =>
        nativeTranscriber(prefs, false, events, s.cancel.signal, kol);
      if (kol && speechModels[kol].mode === "realtime") s.reopen = connectKol;
      const connectService = () => {
        const target = route ? "browser:" + route.model : speechModel;
        if (!isSpeechModel(target)) throw Error("Choose a model.");
        return serviceSink(
          id,
          target,
          prefs,
          events,
          profile,
          s.cancel.signal,
          () => off("provider", { id }),
          route,
        );
      };
      if (speechModel && !kol && speechModels[speechModel].mode === "realtime")
        s.reopen = connectService;
      if (route && !batchRoute(route)) s.reopen = connectService;
      const sink = route
        ? batchRoute(route)
          ? chunkSink(prefs, events, s.cancel, (pcm) =>
              desktopBatch(
                route,
                new Blob([wave(pcm)], { type: "audio/wav" }),
                "wav",
                s.cancel.signal,
              ),
            )
          : await connectService()
        : kol
          ? await connectKol()
          : engine === "native"
            ? await nativeTranscriber(prefs, loopback, events, s.cancel.signal)
            : speechModel
              ? await connectService()
              : await browserTranscriber(prefs, events, profile);
      if (s.cancel.signal.aborted || isStopping(s)) {
        sink.close();
        return;
      }
      s.sink = sink;
      for (const pcm of early) sink.audio(pcm);
      early.length = 0;
      s.ready = true;
      desktopActivity();
      await change(id, { phase: "recording" });
      if (prefs.meetingMinutes)
        s.limit = setTimeout(() => {
          void stop(s, true, undefined, true).catch(() => {});
        }, prefs.meetingMinutes * 60000);
    } catch (e) {
      if (session)
        await stop(
          session,
          false,
          e instanceof Error ? e.message : aiError("capture_failed"),
        );
      throw e;
    } finally {
      beginning = false;
    }
  }
  meetingTabMenu.register(async (_info, source) => {
    if (!source?.active || source.incognito || source.id === undefined) return;
    try {
      if (!capture) {
        const profile = await meetingProfile();
        const desktopRoute = (await policies(profile)).meeting.route;
        const key = "mods.meeting.engine." + profile;
        const engine =
          (await api.storage.local.get(key))[key] ??
          ((await api.permissions.contains(aiPermission))
            ? "native"
            : "browser");
        await begin({
          source: "tab",
          mic: "",
          target: source.id,
          desktopRoute,
          engine: !desktopRoute && engine === "native" ? "native" : "browser",
          speechModel:
            !desktopRoute && isSpeechModel(engine) ? engine : undefined,
        });
      }
    } catch (e) {
      await api.storage.session.set({
        [issueKey]: e instanceof Error ? e.message : aiError("capture_failed"),
      });
    }
    await api.tabs.create({ url: page, windowId: source.windowId });
  });
  function checkOwner(id: number, url?: string) {
    const s = capture;
    if (s?.owner?.id === id && url !== s.owner.url)
      void stop(s, true, aiError("capture_changed")).catch(() => {});
  }
  api.tabs.onRemoved.addListener((id) => {
    checkOwner(id);
  });
  api.tabs.onUpdated.addListener((id, changed, tab) => {
    if (changed.url || changed.status === "loading")
      checkOwner(id, changed.url ?? tab.pendingUrl ?? tab.url);
  });
  api.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (
      sender.id !== api.runtime.id ||
      sender.tab?.incognito ||
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      typeof message.type !== "string" ||
      !message.type.startsWith("mods.meeting.")
    )
      return;
    const type = message.type.slice("mods.meeting.".length),
      s = capture;
    const data = message as Record<string, unknown>;
    if (
      sender.url === audioPage &&
      !sender.tab &&
      !s &&
      type === "finished" &&
      data.automatic === true &&
      typeof data.id === "string"
    ) {
      void reconcile(data.id).then(
        () => {
          respond({ ok: true });
        },
        () => {
          respond({ ok: false });
        },
      );
      return true;
    }
    // A replacement worker has no connection to the former provider. Reject the
    // frame immediately so offscreen can release its tracks before reconciliation.
    if (sender.url === audioPage && !sender.tab && !s && type === "chunk") {
      respond({ ok: false, error: aiError("meeting_lost") });
      void reconcile().catch(() => {});
      return;
    }
    if (sender.url === audioPage && !sender.tab && s && data.id === s.id) {
      if (type === "chunk") {
        const pcm = data.pcm;
        try {
          if (
            typeof pcm !== "string" ||
            !pcm.length ||
            pcm.length > Math.ceil((meetingPcmFrame * 2) / 3) * 4 ||
            s.finished
          )
            throw Error();
          if (!s.paused) {
            s.sink?.audio(pcm);
            if (data.voiced !== false) s.silentSince = Date.now();
            else if (
              s.silence &&
              s.ready &&
              !s.stopping &&
              !s.changing &&
              Date.now() - s.silentSince >= s.silence
            )
              void pauseMeeting(s, true)
                .catch(() => stop(s, true, "Safe Stop finished the Meeting."))
                .catch(() => {});
          }
          respond({ ok: true });
        } catch {
          respond({ ok: false, error: aiError("capture_delayed") });
        }
        return;
      }
      if (type === "finished") {
        void stop(
          s,
          true,
          typeof data.failure === "string" ? data.failure : undefined,
        ).catch(() => {});
        respond({ ok: true });
        return;
      }
      if (type === "mic-lost") {
        void change(s.id, {
          muted: true,
          mic: "",
          failure: "Microphone disconnected. Choose another input.",
        }).catch(() => {});
        respond({ ok: true });
        return;
      }
      if (type === "clip-ended") {
        void change(s.id, {
          clip: undefined,
          ...(typeof data.error === "string" ? { failure: data.error } : {}),
        }).catch(() => {});
        respond({ ok: true });
        return;
      }
    }
    if (sender.url?.split(/[?#]/, 1)[0] !== page || sender.frameId !== 0) {
      if (
        sender.tab ||
        sender.url?.split("?", 1)[0] !== api.runtime.getURL("assistant.html")
      )
        return;
    }
    async function action() {
      if (!sender.tab && !(await isAssistantPanel(sender)))
        throw Error("Open Meetings in the side panel.");
      if (type === "view") return reconcile();
      if (type === "new")
        return queue(async () => {
          const current = await readMeeting();
          if (current?.phase === "complete" && current.id === data.id)
            await api.storage.session.remove([meetingKey, issueKey]);
        });
      if (type === "start") return begin(captureOptions.parse(data.options));
      const profile = await meetingProfile();
      if (type === "delete" && typeof data.id === "string") {
        const id = data.id;
        return queue(async () => {
          await removeRecord(id, profile);
          if ((await readMeeting())?.id === id)
            await api.storage.session.remove([meetingKey, issueKey]);
        });
      }
      if (type === "summarize" && typeof data.id === "string") {
        const item = await getRecord(data.id, profile);
        if (!item.ended || item.engine === "browser")
          throw Error("Choose a saved desktop Meeting.");
        const parts = await passages(item.id, profile);
        const notes = {
          summary: "",
          actions: [] as string[],
          decisions: [] as string[],
        };
        let text = "";
        async function consume() {
          if (!text.trim()) return;
          const result = await aiRequest({
            action: "meeting-summarize",
            transcript: text,
          });
          const value = meetingNotes.parse(
            "notes" in result ? result.notes : undefined,
          );
          notes.summary += value.summary + "\n";
          notes.actions.push(...value.actions);
          notes.decisions.push(...value.decisions);
          text = "";
        }
        for (const part of parts) {
          if (text.length + part.text.length > 40000) await consume();
          text += part.text + "\n";
        }
        await consume();
        await editRecord(item.id, profile, { notes });
        return;
      }
      if (type === "stop" && s?.id === data.id && s) return stop(s);
      if (!s && type === "stop") return reconcile();
      if (
        !s ||
        s !== capture ||
        s.profile !== profile ||
        (data.id !== undefined && s.id !== data.id)
      )
        throw Error("This Meeting is no longer active.");
      if (type === "stop") return stop(s);
      if (!s.ready || s.stopping) throw Error("Wait for capture to start.");
      if (type === "flush") {
        if (!s.loopback) await off("flush", { id: s.id });
        s.sink?.flush();
        return;
      }
      if (type === "pause") return pauseMeeting(s, false);
      if (
        type === "mic" &&
        typeof data.mic === "string" &&
        data.mic.length <= 256 &&
        !s.loopback
      ) {
        await off("mic", {
          id: s.id,
          mic: data.mic,
          muted: data.muted === true,
        });
        return change(s.id, {
          mic: data.mic,
          muted: data.muted === true,
          failure: undefined,
        });
      }
      if (type === "visual" && !s.paused) {
        if (
          data.kind !== "image" &&
          data.kind !== "clip" &&
          data.kind !== "end"
        )
          throw Error("Unknown capture.");
        const at = Date.now();
        let image: string | undefined;
        if (
          data.kind === "image" &&
          !data.streamId &&
          typeof data.windowId === "number"
        ) {
          const [tab] = await api.tabs.query({
            active: true,
            windowId: data.windowId,
          });
          if (
            !tab ||
            tab.incognito ||
            tab.pendingUrl ||
            !/^https?:/.test(tab.url) ||
            (tab.splitViewId ?? -1) >= 0
          )
            throw Error("Choose an active, unsplit web tab.");
          image = await api.tabs.captureVisibleTab(tab.windowId, {
            format: "png",
          });
          const after = await api.tabs.get(tab.id);
          if (
            !after.active ||
            after.pendingUrl ||
            after.url !== tab.url ||
            after.windowId !== tab.windowId
          )
            throw Error("Tab changed. Screenshot discarded.");
        }
        if (
          s.cancel.signal.aborted ||
          capture !== s ||
          isStopping(s) ||
          capturePaused(s)
        )
          throw Error("Meeting ended.");
        await off(
          "visual",
          {
            id: s.id,
            profile,
            kind: data.kind,
            streamId: data.streamId,
            image,
            at: at - s.started,
          },
          true,
        );
        if (data.kind !== "image")
          await change(s.id, { clip: data.kind === "clip" ? at : undefined });
        return;
      }
      throw Error("Meeting action unavailable.");
    }
    void action().then(
      () => {
        respond({ ok: true });
      },
      (error: unknown) => {
        respond({
          ok: false,
          error:
            error instanceof Error ? error.message : "Meeting action failed.",
        });
      },
    );
    return true;
  });
}
