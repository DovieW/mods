import {
  editorProfile,
  readSettings,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import {
  noticeKey,
  noticeLabels,
  noticeTime,
  type NoticeType,
} from "../../../platform/storage/overlay-times";
import { playbackSettingsKey } from "../../../contracts/playback-speed";
import { playbackFrom } from "../../playback-speed/public-options";

async function read() {
  const edit = editorProfile();
  const values = await readSettings(
    "local",
    [noticeKey, playbackSettingsKey],
    edit,
  );
  const raw: unknown = values[noticeKey];
  const notices: Record<string, unknown> =
    raw && typeof raw === "object" ? { ...raw } : {};
  return { edit, notices, playback: playbackFrom(values[playbackSettingsKey]) };
}
const keys = Object.keys(noticeLabels) as NoticeType[];
export async function loadTimes() {
  const { playback, notices } = await read();
  const times = {} as Record<NoticeType, number>;
  for (const key of keys) times[key] = noticeTime(notices, key);
  return {
    ...times,
    progress: notices.progress !== false,
    duration: playback.overlay.duration / 1000,
    seekDuration: playback.overlay.seekDuration / 1000,
  };
}
export type Times = Awaited<ReturnType<typeof loadTimes>>;
export async function saveTimes(next: Times, previous: Times) {
  const { edit, playback, notices } = await read();
  const patch: Record<string, unknown> = {};
  for (const key of [...keys, "progress"] as const) {
    if (next[key] === previous[key]) continue;
    notices[key] = next[key];
    patch[noticeKey] = notices;
  }
  for (const key of ["duration", "seekDuration"] as const) {
    if (next[key] === previous[key]) continue;
    playback.overlay[key] = Math.round(next[key] * 1000);
    patch[playbackSettingsKey] = playback;
  }
  if (Object.keys(patch).length) await writeSettings("local", patch, edit);
}
