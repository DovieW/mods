import {
  equalProfileSettings,
  type Profile,
} from "../../core/settings-profiles/model";
import {
  keepProfileSnapshots,
  profileRecoveryKey,
  readProfileSnapshots,
  type ProfileSnapshot,
} from "../../core/settings-profiles/recovery";

export async function readProfileRecovery(storage = chrome.storage) {
  const entries = await storage.local.get(profileRecoveryKey);
  return readProfileSnapshots(entries[profileRecoveryKey]);
}

// Called with the settings profile lock held, before projecting shared values.
export async function captureProfileRecovery(
  profiles: Profile[],
  reason: ProfileSnapshot["reason"],
  storage = chrome.storage,
) {
  const history = await readProfileRecovery(storage);
  const time = Date.now();
  const today = new Date(time).toDateString();
  const existing = new Map<string, ProfileSnapshot>();
  for (const entry of history) {
    if (entry.reason === reason && !existing.has(entry.profile.id))
      existing.set(entry.profile.id, entry);
  }
  const additions = profiles.flatMap((profile): ProfileSnapshot[] => {
    if (!Object.keys(profile.values).length) return [];
    const last = existing.get(profile.id);
    const copy = { ...profile, shared: false };
    if (
      last &&
      (reason === "daily"
        ? new Date(last.time).toDateString() === today
        : equalProfileSettings(last.profile, copy))
    )
      return [];
    return [{ id: crypto.randomUUID(), time, reason, profile: copy }];
  });
  if (!additions.length) return;
  const kept = keepProfileSnapshots([...additions, ...history]);
  if (reason === "incoming" && additions.some((entry) => !kept.includes(entry)))
    throw Error("Could not save a recovery copy before applying Chrome Sync.");
  await storage.local.set({ [profileRecoveryKey]: kept });
}
