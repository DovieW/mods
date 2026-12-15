import { OptionalSetting } from "../../../ui/optional-setting";
import { videoMenu } from "../adapters/menu";

export function VideoSaveSettings() {
  return (
    <OptionalSetting
      id="video-saving"
      label="Show Save video in the right-click menu"
      description="Save a direct video file or a finished, unencrypted HLS stream with audio and video together."
      read={videoMenu.enabled}
      write={videoMenu.set}
    />
  );
}
