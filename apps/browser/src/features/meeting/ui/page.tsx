import { ModIcon } from "../../../ui/mod-icon";
import { useEffect, useState } from "react";
import type { MeetingState } from "../../../contracts/meeting";
import {
  copyMeetingSummary,
  meetingAction,
  meetingIssue,
  openMeetingPage,
  openMeetingSidebar,
} from "../adapters/page";
import { readMeeting, watchMeeting } from "../adapters/storage";
import { MeetingPreferencesPanel } from "./preferences";

const phaseText = {
  starting: "Starting audio capture…",
  recording: "Recording and transcribing",
  finishing: "Finishing transcription…",
  complete: "Meeting ended",
};

function notesText(state: MeetingState) {
  if (!state.notes) return state.transcript;
  const { summary, decisions, actions } = state.notes;
  return [
    "Summary",
    summary,
    ...(decisions.length
      ? ["Decisions", ...decisions.map((item) => "- " + item)]
      : []),
    ...(actions.length
      ? ["Action items", ...actions.map((item) => "- " + item)]
      : []),
    "Transcript",
    state.transcript,
  ].join("\n\n");
}

export function MeetingPage({ panel }: { panel: boolean }) {
  const [state, setState] = useState<MeetingState>();
  const [ready, setReady] = useState(false);
  const [working, setWorking] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const visibleTranscript = [state?.transcript, state?.draft]
    .filter(Boolean)
    .join("\n");

  useEffect(() => {
    let active = true;
    function refresh() {
      void readMeeting().then(
        (current) => {
          if (active) {
            setState(current);
            setReady(true);
            if (current) setDirty(false);
          }
        },
        () => {
          if (active) setError("Couldn’t read the current meeting.");
        },
      );
    }
    refresh();
    void meetingAction("view").catch(() => {});
    void meetingIssue()
      .then((issue) => {
        if (active && issue) setError(issue);
      })
      .catch(() => {});
    const stop = watchMeeting(refresh);
    return () => {
      active = false;
      stop();
    };
  }, []);

  function run(label: string, action: () => Promise<unknown>, success = "") {
    setError("");
    setNotice("");
    setWorking(label);
    void action()
      .then(
        () => {
          setNotice(success);
        },
        (reason: unknown) => {
          setError(
            reason instanceof Error
              ? reason.message
              : "Couldn’t finish this action.",
          );
        },
      )
      .finally(() => {
        setWorking("");
      });
  }

  return (
    <main
      className="workspace"
      style={{ margin: "auto", padding: "24px 16px", maxWidth: "54rem" }}
    >
      <header className="workspace-toolbar" style={{ flexWrap: "wrap" }}>
        <h1 style={{ margin: 0 }}>
          <span className="mod-label">
            <ModIcon name="meeting-notes" size={24} />
            Meeting notes
          </span>
        </h1>
        <button
          type="button"
          onClick={() => {
            run("", panel ? openMeetingPage : openMeetingSidebar);
          }}
        >
          {panel ? "Open in a tab" : "Open in sidebar"}
        </button>
      </header>
      {ready && !state && (
        <section>
          <h2>Start a meeting</h2>
          <p className="muted">
            On a browser call, right-click and choose Transcribe audio from this
            tab. On Kubuntu, start desktop audio to hear the default output
            device, including native meeting apps.
          </p>
          <p id="audio-share-note">
            During capture, the desktop helper sends the selected playback audio
            to OpenAI.
          </p>
          <MeetingPreferencesPanel onDirty={setDirty} />
          <div className="settings-actions">
            <button
              type="button"
              disabled={!!working || dirty}
              aria-describedby="audio-share-note"
              onClick={() => {
                run("Starting desktop audio", () => meetingAction("desktop"));
              }}
            >
              Start desktop audio
            </button>
            <button
              type="button"
              disabled={!!working}
              onClick={() => {
                run(
                  "Checking setup",
                  () => meetingAction("status"),
                  "The helper found a key.",
                );
              }}
            >
              Check OpenAI setup
            </button>
          </div>
        </section>
      )}
      {state && (
        <>
          <p role="status">
            {phaseText[state.phase]} ·{" "}
            {state.source === "tab" ? "Tab playback" : "Desktop output"} ·{" "}
            {state.mode === "realtime" ? "Realtime" : "Chunks"}
          </p>
          {state.timedOut && <p role="status">Meeting time limit reached.</p>}
          <div className="settings-actions">
            {state.phase !== "complete" ? (
              <button
                type="button"
                disabled={state.phase === "finishing" || !!working}
                onClick={() => {
                  run("Stopping recording", () => meetingAction("stop"));
                }}
              >
                Stop recording
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={!state.transcript || !!working}
                  onClick={() => {
                    run("Generating notes", () => meetingAction("summarize"));
                  }}
                >
                  {state.notes ? "Regenerate notes" : "Generate notes"}
                </button>
                <button
                  type="button"
                  disabled={!!working}
                  onClick={() => {
                    run("Clearing meeting", () => meetingAction("clear"));
                  }}
                >
                  Clear meeting
                </button>
              </>
            )}
            {state.phase === "recording" && state.mode === "chunks" && (
              <button
                type="button"
                disabled={!!working}
                onClick={() => {
                  run("Sending chunk", () => meetingAction("flush"));
                }}
              >
                Send chunk now
              </button>
            )}
            {visibleTranscript && (
              <button
                type="button"
                onClick={() => {
                  run(
                    "Copying transcript",
                    () => copyMeetingSummary(visibleTranscript),
                    "Copied.",
                  );
                }}
              >
                Copy transcript
              </button>
            )}
            {state.notes && (
              <button
                type="button"
                onClick={() => {
                  run(
                    "Copying meeting",
                    () => copyMeetingSummary(notesText(state)),
                    "Copied.",
                  );
                }}
              >
                Copy notes and transcript
              </button>
            )}
          </div>
          {state.notes && (
            <section aria-label="Generated notes">
              <h2>Summary</h2>
              <p>{state.notes.summary}</p>
              {state.notes.decisions.length > 0 && (
                <>
                  <h3>Decisions</h3>
                  <ul>
                    {state.notes.decisions.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                </>
              )}
              {state.notes.actions.length > 0 && (
                <>
                  <h3>Action items</h3>
                  <ul>
                    {state.notes.actions.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}
          <section aria-label="Transcript">
            <h2>Transcript</h2>
            {visibleTranscript ? (
              <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {visibleTranscript}
              </p>
            ) : (
              <p className="muted">
                {state.phase === "complete"
                  ? "No speech was transcribed."
                  : "Waiting for the first audio segment…"}
              </p>
            )}
          </section>
        </>
      )}
      {(working || notice) && (
        <p role="status">{working ? working + "…" : notice}</p>
      )}
      {(error || state?.failure) && (
        <p role="alert">{error || state?.failure}</p>
      )}
    </main>
  );
}
