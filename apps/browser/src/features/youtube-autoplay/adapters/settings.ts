import {
  editorProfile,
  readSettings,
  writeSettings,
} from "../../../platform/storage/settings-profiles";
import { policy, policyKey } from "../domain/gate";
import { scopedPageObserver } from "../../../platform/chrome/page-observer";

const sites = ["https://www.youtube.com/*", "https://m.youtube.com/*"];
export const youtubeAutoplay = scopedPageObserver("youtube-autoplay", sites, [
  { js: ["youtube-autoplay.js"], runAt: "document_start" },
  { js: ["youtube-preflight.js"], runAt: "document_start", world: "MAIN" },
]);

export async function readAutoplay() {
  const [state, values] = await Promise.all([
    youtubeAutoplay.read(),
    readSettings("local", policyKey, editorProfile()),
  ]);
  return { ...state, ...policy(values[policyKey]) };
}

export async function saveAutoplay(
  mode: string,
  seconds: number,
  request: boolean,
) {
  if (request && !(await chrome.permissions.request({ origins: sites })))
    throw Error("Allow YouTube access to block autoplay.");
  await writeSettings("local", {
    [youtubeAutoplay.key]: mode !== "allow",
    [policyKey]: { all: mode === "all", seconds },
  });
}
