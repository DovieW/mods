import { policies, meetingProfile } from "../../meeting/public";
import { aiPermission } from "../../../platform/chrome/ai-helper";
import {
  voiceEnabled,
  voiceSettingsKey,
  voiceSites,
  type VoiceSite,
} from "./sites";

export async function setVoiceNoteSite(site: VoiceSite, enabled: boolean) {
  if (
    enabled &&
    !(await chrome.permissions.request({
      ...((await policies(await meetingProfile())).voice.browserModel
        ? {}
        : aiPermission),
      origins: [voiceSites[site].origin + "/*"],
    }))
  )
    throw Error(
      "Allow access to this site and the desktop helper to enable transcripts.",
    );
  const key = voiceSettingsKey(site);
  const before = await voiceEnabled(site);
  await chrome.storage.local.set({ [key]: enabled });
  const result: unknown = await chrome.runtime.sendMessage({
    type: "mods.voiceNotes.update",
  });
  if (
    !result ||
    typeof result !== "object" ||
    !("ok" in result) ||
    result.ok !== true
  ) {
    await chrome.storage.local.set({ [key]: before });
    throw Error("Chrome could not update voice note access.");
  }
}

export async function clearVoiceNoteTranscripts() {
  const result: unknown = await chrome.runtime.sendMessage({
    type: "mods.voiceNotes.clear",
  });
  return (
    !!result &&
    typeof result === "object" &&
    "ok" in result &&
    result.ok === true
  );
}
