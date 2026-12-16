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
        reason instanceof Error ? reason.message : "Couldn’t open Meetings.",
      );
    });
  }
  return (
    <>
      <OptionalSetting
        id="meeting-tab-capture"
        label="Show Transcribe audio from this tab in the right-click menu"
        description="Transcribe the tab’s playback in Meetings. Your selected provider transcribes the audio. Meetings stay on this device until deleted."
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
          Open Meetings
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
