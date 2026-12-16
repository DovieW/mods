import { readAiProviderProfile } from "../../ai-provider/public-settings";
import {
  editorProfile,
  readSettings,
  settingChanges,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  defaultMeetingPreferences,
  meetingKey,
  meetingPreferences,
  meetingPreferencesKey,
  meetingState,
  type MeetingPreferences,
} from "../../../contracts/meeting";
export async function readMeeting() {
  const state = meetingState.safeParse(
    (await chrome.storage.session.get(meetingKey))[meetingKey],
  );
  return state.success ? state.data : undefined;
}

export function watchMeeting(refresh: () => void) {
  function changed(changes: Record<string, chrome.storage.StorageChange>) {
    if (meetingKey in changes) refresh();
  }
  chrome.storage.session.onChanged.addListener(changed);
  return () => {
    chrome.storage.session.onChanged.removeListener(changed);
  };
}

export async function readMeetingPreferences() {
  const stored = (
    await readSettings("local", meetingPreferencesKey, editorProfile())
  )[meetingPreferencesKey];
  return meetingPreferences.safeParse(stored).data ?? defaultMeetingPreferences;
}

export async function saveMeetingPreferences(value: MeetingPreferences) {
  const parsed = meetingPreferences.safeParse(value);
  if (!parsed.success)
    throw Error(
      "Enter a valid model ID and durations. Overlap must be shorter than the chunk.",
    );
  await writeSettings("local", { [meetingPreferencesKey]: parsed.data });
}

export function watchMeetingPreferences(refresh: () => void) {
  function changed(changes: Record<string, chrome.storage.StorageChange>) {
    if (
      meetingPreferencesKey in
      settingChanges(changes, "local", "local", Boolean(editorProfile()))
    )
      refresh();
  }
  chrome.storage.local.onChanged.addListener(changed);
  return () => {
    chrome.storage.local.onChanged.removeListener(changed);
  };
}

export async function meetingProfile() {
  return (await readAiProviderProfile()).id;
}
