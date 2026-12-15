import { extensionZip } from "../domain/zip";

const worker = self as unknown as {
  addEventListener: (
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ) => void;
  postMessage: (data: unknown, options?: { transfer: Transferable[] }) => void;
};
worker.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (!(event.data instanceof ArrayBuffer)) return;
  try {
    const { bytes, name } = extensionZip(new Uint8Array(event.data));
    const archive = new Uint8Array(bytes);
    worker.postMessage({ name, archive }, { transfer: [archive.buffer] });
  } catch (reason) {
    worker.postMessage({
      error:
        reason instanceof Error
          ? reason.message
          : "Could not open the archive.",
    });
  }
});
