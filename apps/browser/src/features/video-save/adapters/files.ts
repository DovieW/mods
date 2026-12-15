import { videoName } from "../domain/video";

export async function requestStreamAccess(url: URL) {
  const origin = `${url.protocol}//${url.hostname}/*`;
  if (!(await chrome.permissions.request({ origins: [origin] })))
    throw Error("Allow access to the video host to read this stream.");
}

export async function downloadVideoFile(address: URL, suffix: string) {
  if (!(await chrome.permissions.contains({ permissions: ["downloads"] })))
    throw Error("Allow download access in Video saving settings.");
  await chrome.downloads.download({
    url: address.href,
    filename: videoName(address, suffix),
    saveAs: true,
  });
}

type SaveWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileSystemFileHandle>;
};

export async function openVideoOutput(url: URL, extension: "mp4" | "ts") {
  const picker = (window as SaveWindow).showSaveFilePicker;
  if (!picker)
    throw Error(
      "This version of Chrome can’t choose an output file for streams.",
    );
  const handle = await picker.call(window, {
    suggestedName: videoName(url, extension),
    types: [
      {
        description:
          extension === "mp4" ? "MP4 video" : "MPEG transport stream",
        accept: {
          [extension === "mp4" ? "video/mp4" : "video/mp2t"]: ["." + extension],
        },
      },
    ],
  });
  return handle.createWritable();
}
