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
          ? "Voice note cache cleared."
          : "Could not clear the cache. Wait for any active transcription to finish.",
      );
    } catch {
      setFeedback("Could not clear the cache.");
    }
  }
  const sites: VoiceSite[] = ["whatsapp", "messages"];
  return (
    <div id="voice-notes">
      <p>
        Transcribe a selected message. Choose an account and whether to keep
        audio in Meetings → Transcription accounts and history. Clearing the
        recent cache leaves saved library entries intact.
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
          Clear recent cache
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
