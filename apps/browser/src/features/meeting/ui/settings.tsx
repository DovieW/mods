import { useState } from "react";
import { OptionalSetting } from "../../../ui/optional-setting";
import { meetingTabMenu } from "../adapters/menu";
import { openMeetingPage, openMeetingSidebar } from "../adapters/page";

export function MeetingSettings() {
  const [error, setError] = useState("");
  function open(action: () => Promise<unknown>) {
    setError("");
    void action().catch((reason: unknown) => {
      setError(
        reason instanceof Error
          ? reason.message
          : "Couldn’t open Meeting notes.",
      );
    });
  }
  return (
    <>
      <OptionalSetting
        id="meeting-tab-capture"
        label="Show Transcribe audio from this tab in the right-click menu"
        description="Transcribe the tab’s playback in Meeting notes. During capture, the desktop helper sends audio to OpenAI and Chrome keeps the transcript for this session."
        read={meetingTabMenu.enabled}
        write={meetingTabMenu.set}
      />
      <div className="settings-actions">
        <button
          type="button"
          onClick={() => {
            open(openMeetingPage);
          }}
        >
          Open Meeting notes
        </button>
        <button
          type="button"
          onClick={() => {
            open(openMeetingSidebar);
          }}
        >
          Open meeting sidebar
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
