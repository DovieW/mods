export const voiceSites = {
  whatsapp: { name: "WhatsApp Web", origin: "https://web.whatsapp.com" },
  messages: { name: "Google Messages", origin: "https://messages.google.com" },
} as const;
export type VoiceSite = keyof typeof voiceSites;
export const voiceSettingsKey = (site: VoiceSite) =>
  `mods.voiceNotes.enabled.${site}`;
export const voiceCacheKey = "mods.voiceNotes.transcripts";
export const voicePort = "mods.voiceNotes.transcribe";

export function voiceSite(url: string | undefined) {
  const page = URL.parse(url ?? "");
  if (page?.origin === voiceSites.whatsapp.origin) return "whatsapp";
  if (
    page?.origin === voiceSites.messages.origin &&
    /^\/web\/conversations\/[^/]+/.test(page.pathname)
  )
    return "messages";
  return undefined;
}

export async function voiceEnabled(site: VoiceSite) {
  const key = voiceSettingsKey(site);
  return (await chrome.storage.local.get(key))[key] === true;
}

export function onVoiceNoteDisabled(site: VoiceSite, onDisabled: () => void) {
  const key = voiceSettingsKey(site);
  const changed = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (area === "local" && key in changes && changes[key]?.newValue !== true)
      onDisabled();
  };
  chrome.storage.onChanged.addListener(changed);
  return () => {
    chrome.storage.onChanged.removeListener(changed);
  };
}
