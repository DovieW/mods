export async function exportArchive(bytes: Uint8Array, signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./archive-worker.ts", import.meta.url), {
    type: "module",
  });
  try {
    return await new Promise<{ name: string; bytes: Uint8Array<ArrayBuffer> }>(
      (resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            reject(Error("Archive export canceled."));
          },
          { signal },
        );
        worker.addEventListener(
          "error",
          () => {
            reject(Error("Could not start the archive exporter."));
          },
          { once: true, signal },
        );
        worker.addEventListener(
          "message",
          (event: MessageEvent<unknown>) => {
            const { data } = event;
            if (
              data &&
              typeof data === "object" &&
              "name" in data &&
              typeof data.name === "string" &&
              "archive" in data &&
              data.archive instanceof Uint8Array &&
              data.archive.buffer instanceof ArrayBuffer
            ) {
              resolve({ name: data.name, bytes: new Uint8Array(data.archive) });
            } else {
              reject(
                Error(
                  data &&
                    typeof data === "object" &&
                    "error" in data &&
                    typeof data.error === "string"
                    ? data.error
                    : "Could not prepare the archive.",
                ),
              );
            }
          },
          { once: true, signal },
        );
        const buffer =
          bytes.buffer instanceof ArrayBuffer &&
          bytes.byteOffset === 0 &&
          bytes.byteLength === bytes.buffer.byteLength
            ? bytes.buffer
            : new Uint8Array(bytes).buffer;
        worker.postMessage(buffer, [buffer]);
      },
    );
  } finally {
    worker.terminate();
  }
}
