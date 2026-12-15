import { readProfile, type Profile } from "./model";

export const profileRecoveryKey = "mods.settingsProfiles.recovery.v1";
export const dailyProfileAlarm = "browser-mods-profile-snapshot";
export const dailyProfileMinutes = 24 * 60;
const historyBytes = 2 * 1024 * 1024;
const retention = { daily: 14, incoming: 5 };

export type ProfileSnapshot = {
  id: string;
  time: number;
  reason: keyof typeof retention;
  profile: Profile;
};

export function readProfileSnapshots(value: unknown): ProfileSnapshot[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw: unknown) => {
    if (!raw || typeof raw !== "object") return [];
    const { id, time, reason, profile } = raw as Partial<ProfileSnapshot>;
    const saved = readProfile(profile);
    if (
      typeof id !== "string" ||
      typeof time !== "number" ||
      !Number.isFinite(new Date(time).getTime()) ||
      (reason !== "daily" && reason !== "incoming") ||
      !saved
    )
      return [];
    return [{ id, time, reason, profile: { ...saved, shared: false } }];
  });
}

export function keepProfileSnapshots(snapshots: ProfileSnapshot[]) {
  const totals = new Map<string, number>();
  const encoder = new TextEncoder();
  let bytes = profileRecoveryKey.length + 2;
  return snapshots.filter((snapshot) => {
    const key = `${snapshot.profile.id}/${snapshot.reason}`;
    const count = totals.get(key) ?? 0;
    if (count >= retention[snapshot.reason]) return false;
    const size = encoder.encode(JSON.stringify(snapshot)).byteLength + 1;
    if (bytes + size > historyBytes) return false;
    bytes += size;
    totals.set(key, count + 1);
    return true;
  });
}
