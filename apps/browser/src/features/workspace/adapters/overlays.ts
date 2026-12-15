import {
  editorProfile,
  readSettings,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { noticeKey, noticeTime } from "../../../platform/storage/overlay-times";
import { playbackSettingsKey } from "../../../contracts/playback-speed";
import { playbackFrom } from "../../playback-speed/public-options";

async function read() {
  const edit = editorProfile();
  const values = await readSettings(
    "local",
    [noticeKey, playbackSettingsKey],
    edit,
  );
  return {
    edit,
    notices: values[noticeKey],
    playback: playbackFrom(values[playbackSettingsKey]),
  };
}
export async function loadTimes() {
  const { playback, notices } = await read();
  return {
    dark: noticeTime(notices, "dark"),
    slow: noticeTime(notices, "slow"),
    tools: noticeTime(notices, "tools"),
    duration: playback.overlay.duration / 1000,
    seekDuration: playback.overlay.seekDuration / 1000,
  };
}
export type Times = Awaited<ReturnType<typeof loadTimes>>;
export async function saveTimes(next: Times, previous: Times) {
  const { edit, playback } = await read();
  const { dark, slow, tools, duration, seekDuration } = next;
  const changed =
    duration !== previous.duration || seekDuration !== previous.seekDuration;
  await writeSettings(
    "local",
    {
      [noticeKey]: { dark, slow, tools },
      ...(changed && {
        [playbackSettingsKey]: {
          ...playback,
          overlay: {
            ...playback.overlay,
            duration: Math.round(duration * 1000),
            seekDuration: Math.round(seekDuration * 1000),
          },
        },
      }),
    },
    edit,
  );
}
