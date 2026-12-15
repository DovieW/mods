import { useState } from "react";
import { OptionalSetting } from "../../../ui/optional-setting";
import { voiceEnabled, voiceSites, type VoiceSite } from "../adapters/sites";
import {
  clearVoiceNoteTranscripts,
  setVoiceNoteSite,
} from "../adapters/settings";

export function VoiceNoteSettings() {
  const [feedback, setFeedback] = useState("");
  async function clear() {
    try {
      const cleared = await clearVoiceNoteTranscripts();
      setFeedback(
        cleared
          ? "Saved voice note transcripts cleared."
          : "Could not clear transcripts. Wait for any active transcription to finish.",
      );
    } catch {
      setFeedback("Could not clear transcripts.");
    }
  }
  const sites: VoiceSite[] = ["whatsapp", "messages"];
  return (
    <div id="voice-notes">
      <p>
        Transcribe individual voice notes in the conversation. The desktop
        helper sends the selected audio to OpenAI. Browser Mods keeps the
        transcript in this Chrome profile.
      </p>
      {sites.map((site) => (
        <OptionalSetting
          key={site}
          id={`voice-notes-${site}`}
          label={voiceSites[site].name}
          description="Show Transcribe voice note on audio messages."
          read={() => voiceEnabled(site)}
          write={(enabled) => setVoiceNoteSite(site, enabled)}
        />
      ))}
      <div className="settings-actions">
        <button type="button" onClick={() => void clear()}>
          Clear saved transcripts
        </button>
        <a
          href="https://github.com/DovieW/browser-mods/releases"
          target="_blank"
          rel="noreferrer"
        >
          Desktop helper releases
        </a>
      </div>
      <p role="status">{feedback}</p>
    </div>
  );
}
