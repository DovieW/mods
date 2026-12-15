import {
  maxMeetingTranscript,
  meetingKey,
  meetingNotes,
  type MeetingState,
} from "../../../contracts/meeting";
import {
  meetingPcmFrame,
  meetingProtocol,
} from "../../../contracts/meeting-audio";
import {
  AiHelperError,
  aiError,
  aiHost,
  aiPermission,
  aiRequest,
} from "../../../platform/chrome/ai-helper";
import type { BrowserPort } from "../../../platform/chrome/browser";
import type { OffscreenClient } from "../../../platform/chrome/offscreen";
import { meetingTabMenu } from "./menu";
import { readMeeting, readMeetingPreferences } from "./storage";

const encoder = new TextEncoder();
const issueKey = "mods.meeting.issue";

type Capture = {
  id: string;
  source: MeetingState["source"];
  owner: MeetingState["owner"];
  mode: "chunks" | "realtime";
  port: chrome.runtime.Port;
  acceptsAudio: boolean;
  flushing: boolean;
  stopping: boolean;
  started: boolean;
  limit?: ReturnType<typeof setTimeout>;
};

export function registerMeeting(
  api: BrowserPort,
  offscreen: OffscreenClient,
  recordOutcome: (ok: boolean) => Promise<void>,
) {
  const page = api.runtime.getURL("meeting.html");
  const audioPage = api.runtime.getURL("offscreen.html");
  let pending = Promise.resolve<unknown>(undefined);
  let capture: Capture | undefined;
  let summarizing = false;

  function queue<T>(task: () => Promise<T>) {
    const next = pending.then(task);
    pending = next.catch(() => undefined);
    return next;
  }
  async function change(
    id: string,
    modify: (state: MeetingState) => MeetingState,
  ) {
    return queue(async () => {
      const current = await readMeeting();
      if (current?.id !== id) return;
      const next = modify(current);
      if (next !== current)
        await api.storage.session.set({ [meetingKey]: next });
      return next;
    });
  }
  async function finish(id: string, failure?: string) {
    const owned = capture;
    if (owned?.id === id) {
      capture = undefined;
      clearTimeout(owned.limit);
      owned.port.disconnect();
      if (owned.source === "tab")
        await offscreen
          .send("meeting-stop", { id, flush: false }, false)
          .catch(() => {});
    }
    const state = await queue(async () => {
      const current = await readMeeting();
      if (!current || current.id !== id || current.phase === "complete") return;
      const next: MeetingState = {
        ...current,
        phase: "complete",
        ...(failure ? { failure } : {}),
      };
      await api.storage.session.set({ [meetingKey]: next });
      return next;
    });
    if (state) await recordOutcome(!state.failure);
  }
  async function updateTranscript(
    id: string,
    text: string,
    type: "transcript" | "draft",
  ) {
    const limit = aiError("transcript_limit");
    const next = await change(id, (state) => {
      if (state.phase === "complete" || state.failure === limit) return state;
      const transcript =
        type === "transcript" && text.trim()
          ? [state.transcript, text.trim()].filter(Boolean).join("\n")
          : state.transcript;
      const draft = type === "draft" ? text : "";
      if (encoder.encode(transcript + draft).length > maxMeetingTranscript)
        return { ...state, failure: limit };
      return state.transcript === transcript && (state.draft ?? "") === draft
        ? state
        : { ...state, transcript, draft };
    });
    if (next?.failure === limit) await stop(id, false);
  }

  async function begin(
    source: MeetingState["source"],
    owner?: MeetingState["owner"],
  ) {
    if (!(await api.permissions.contains(aiPermission)))
      throw Error("Allow access to the desktop helper.");
    const [ready, prefs] = await Promise.all([
      aiRequest({ action: "ai-status" }),
      readMeetingPreferences(),
    ]);
    if (
      !("meetingProtocol" in ready) ||
      ready.meetingProtocol !== meetingProtocol
    )
      throw new AiHelperError("helper_missing");
    if (source === "desktop" && !("desktop" in ready && ready.desktop === true))
      throw new AiHelperError("desktop_audio_unavailable");

    return queue(async () => {
      if (await readMeeting())
        throw Error(
          "Copy and clear the current meeting before starting another.",
        );
      const id = crypto.randomUUID();
      const state: MeetingState = {
        id,
        source,
        phase: "starting",
        started: Date.now(),
        mode: prefs.mode,
        transcript: "",
        ...(owner ? { owner } : {}),
      };
      await api.storage.session.remove(issueKey);
      await api.storage.session.set({ [meetingKey]: state });
      try {
        const port = api.runtime.connectNative(aiHost);
        const session: Capture = {
          id,
          source,
          owner,
          mode: prefs.mode,
          port,
          acceptsAudio: source === "tab",
          flushing: false,
          stopping: false,
          started: false,
        };
        capture = session;
        port.onMessage.addListener((message: unknown) => {
          if (
            capture !== session ||
            !message ||
            typeof message !== "object" ||
            !("event" in message)
          )
            return;
          if (message.event === "started") {
            session.started = true;
            void change(id, (current) =>
              current.phase === "starting"
                ? { ...current, phase: "recording", started: Date.now() }
                : current,
            ).catch(() => {});
            if (
              prefs.meetingMinutes &&
              !session.stopping &&
              session.limit === undefined
            )
              session.limit = setTimeout(() => {
                void stop(id, true, true).catch(() => {});
              }, prefs.meetingMinutes * 60_000);
          } else if (
            message.event === "transcript" ||
            message.event === "draft"
          ) {
            if (
              "text" in message &&
              typeof message.text === "string" &&
              message.text.length <= 16_000
            )
              void updateTranscript(id, message.text, message.event).catch(
                () => {},
              );
          } else if (message.event === "gap") {
            void updateTranscript(
              id,
              "[Audio interrupted. Realtime reconnected.]",
              "transcript",
            ).catch(() => {});
          } else if (message.event === "error") {
            void finish(
              id,
              aiError("code" in message ? message.code : undefined),
            ).catch(() => {});
          } else if (message.event === "done") {
            void finish(id).catch(() => {});
          }
        });
        port.onDisconnect.addListener(() => {
          // Reading lastError acknowledges an unexpected native disconnect.
          const disconnected = api.runtime.lastError;
          if (capture === session)
            void finish(
              id,
              aiError(
                disconnected && !session.started
                  ? "helper_missing"
                  : "meeting_lost",
              ),
            ).catch(() => {});
        });
        port.postMessage({
          action: "meeting-session",
          protocol: meetingProtocol,
          source,
          preferences: prefs,
        });
        return session;
      } catch {
        const failed = capture;
        capture = undefined;
        failed?.port.disconnect();
        await api.storage.session.set({
          [meetingKey]: {
            ...state,
            phase: "complete",
            failure: aiError("helper_missing"),
          },
        });
        throw new AiHelperError("helper_missing");
      }
    });
  }

  async function stop(
    id: string,
    flush: boolean,
    timedOut = false,
    failure?: string,
  ) {
    const session = capture;
    if (session?.id !== id || session.stopping) return;
    session.stopping = true;
    session.acceptsAudio = flush && session.source === "tab";
    clearTimeout(session.limit);
    await change(id, (state) =>
      state.phase === "complete"
        ? state
        : {
            ...state,
            phase: "finishing",
            ...(timedOut ? { timedOut } : {}),
            ...(failure ? { failure } : {}),
          },
    );
    const audio =
      session.source === "tab"
        ? await offscreen
            .send("meeting-stop", { id, flush }, false)
            .catch(() => undefined)
        : undefined;
    if (audio && flush) return;
    sendStop(session, flush);
  }

  function sendStop(session: Capture, flush: boolean) {
    try {
      session.port.postMessage({ action: "stop", flush });
    } catch {
      void finish(session.id, aiError("meeting_lost")).catch(() => {});
    }
  }

  async function forceSend() {
    const session = capture;
    if (
      !session ||
      session.stopping ||
      session.flushing ||
      session.mode !== "chunks"
    )
      return;
    session.flushing = true;
    try {
      if (session.source === "tab") {
        const result = await offscreen.send(
          "meeting-flush",
          { id: session.id },
          false,
        );
        if (
          !result ||
          typeof result !== "object" ||
          !("ok" in result) ||
          result.ok !== true
        )
          throw new AiHelperError("meeting_lost");
      }
      if (capture?.id === session.id && !capture.stopping)
        session.port.postMessage({ action: "flush" });
    } finally {
      session.flushing = false;
    }
  }

  async function openPage(windowId: number) {
    await api.tabs.create({ url: page, windowId });
  }

  meetingTabMenu.register(async (_info, source) => {
    if (
      !source?.active ||
      source.incognito ||
      source.id === undefined ||
      !source.url ||
      source.pendingUrl
    )
      return;
    const owner = { id: source.id, url: source.url };
    let session: Capture | undefined;
    try {
      if (await readMeeting()) {
        await openPage(source.windowId);
        return;
      }
      const streamId = await api.tabCapture.getMediaStreamId({
        targetTabId: owner.id,
      });
      const live = await api.tabs.get(owner.id);
      if (
        !live.active ||
        live.incognito ||
        live.pendingUrl ||
        live.url !== owner.url
      )
        return;
      session = await begin("tab", owner);
      const result = await offscreen.send("meeting-start", {
        id: session.id,
        streamId,
      });
      if (
        !result ||
        typeof result !== "object" ||
        !("ok" in result) ||
        result.ok !== true
      )
        throw new AiHelperError("capture_failed");
      if (capture !== session || session.stopping)
        await offscreen.send(
          "meeting-stop",
          { id: session.id, flush: false },
          false,
        );
    } catch (failure) {
      const message =
        failure instanceof AiHelperError
          ? failure.message
          : aiError("capture_failed");
      if (session) await finish(session.id, message);
      else if (!(await readMeeting()))
        await api.storage.session.set({ [issueKey]: message });
    }
    await openPage(source.windowId).catch(() => {});
  });

  async function summarize() {
    const state = await readMeeting();
    if (summarizing || state?.phase !== "complete" || !state.transcript.trim())
      return;
    summarizing = true;
    try {
      const response = await aiRequest({
        action: "meeting-summarize",
        transcript: state.transcript,
      });
      const notes = meetingNotes.parse(
        "notes" in response ? response.notes : undefined,
      );
      await change(state.id, (current) => ({ ...current, notes }));
    } finally {
      summarizing = false;
    }
  }

  function checkOwner(id: number, url?: string) {
    const session = capture;
    if (session?.owner?.id === id && url !== session.owner.url)
      void stop(session.id, false, false, aiError("capture_changed")).catch(
        () => {},
      );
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
    const type = message.type;
    const session = capture;
    if (
      sender.url === audioPage &&
      !sender.tab &&
      session?.source === "tab" &&
      "id" in message &&
      message.id === session.id
    ) {
      if (type === "mods.meeting.chunk") {
        const pcm = "pcm" in message && message.pcm;
        if (
          !session.acceptsAudio ||
          typeof pcm !== "string" ||
          !pcm.length ||
          pcm.length > Math.ceil((meetingPcmFrame * 2) / 3) * 4
        ) {
          respond({ ok: false });
          return;
        }
        try {
          session.port.postMessage({ action: "audio", pcm });
          respond({ ok: true });
        } catch {
          respond({ ok: false, error: aiError("meeting_lost") });
        }
        return;
      }
      if (type === "mods.meeting.finished") {
        session.acceptsAudio = false;
        if ("failure" in message && typeof message.failure === "string") {
          const failure = message.failure.slice(0, 400);
          void finish(session.id, failure).catch(() => {});
        } else if (session.stopping) sendStop(session, true);
        else {
          session.stopping = true;
          void change(session.id, (state) => ({ ...state, phase: "finishing" }))
            .then(() => {
              sendStop(session, true);
            })
            .catch(() => {});
        }
        respond({ ok: true });
        return;
      }
    }
    if (sender.url?.split(/[?#]/, 1)[0] !== page || sender.frameId !== 0)
      return;
    async function action() {
      if (type === "mods.meeting.status") {
        const status = await aiRequest({ action: "ai-status" });
        if (
          !("meetingProtocol" in status) ||
          status.meetingProtocol !== meetingProtocol
        )
          throw new AiHelperError("helper_missing");
      } else if (type === "mods.meeting.desktop") {
        await begin("desktop");
      } else if (type === "mods.meeting.stop" && capture) {
        await stop(capture.id, true);
      } else if (type === "mods.meeting.flush") {
        await forceSend();
      } else if (type === "mods.meeting.summarize") {
        await summarize();
      } else if (type === "mods.meeting.clear") {
        await queue(async () => {
          if ((await readMeeting())?.phase === "complete")
            await api.storage.session.remove([meetingKey, issueKey]);
        });
      } else if (type === "mods.meeting.view" || type === "mods.meeting.stop") {
        const stale = await readMeeting();
        if (!capture && stale && stale.phase !== "complete")
          await finish(stale.id, aiError("meeting_lost"));
      } else {
        return { error: "This meeting action is unavailable." };
      }
      return { ok: true };
    }
    void action().then(respond, (failure: unknown) => {
      respond({
        error: failure instanceof Error ? failure.message : aiError(undefined),
      });
    });
    return true;
  });
}
