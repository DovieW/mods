// This script runs in a manifest sandbox with an opaque origin. It accepts
// one transferred channel from the embedding extension page, never the web.
window.addEventListener("message", function start(event: MessageEvent) {
  if (
    parent === window ||
    event.source !== parent ||
    event.origin !== new URL(location.href).origin ||
    event.ports.length !== 1 ||
    event.data !== "offline-python"
  )
    return;
  window.removeEventListener("message", start);
  const port = event.ports[0];
  if (!port) return;
  port.onmessage = ({
    data,
  }: {
    data: { worker: ArrayBuffer; job: unknown };
  }) => {
    port.onmessage = null;
    const url = URL.createObjectURL(
      new Blob([data.worker], { type: "text/javascript" }),
    );
    const worker = new Worker(url);
    const channel = new MessageChannel();
    const finish = (result: unknown) => {
      worker.terminate();
      URL.revokeObjectURL(url);
      channel.port1.close();
      port.postMessage(result);
      port.close();
    };
    const timer = setTimeout(() => {
      finish({ error: "Python exceeded its 10 second limit." });
    }, 10000);
    worker.onerror = (e) => {
      e.preventDefault();
      clearTimeout(timer);
      finish({ error: "Python failed to start. Check the installed runtime." });
    };
    channel.port1.onmessage = ({ data: result }) => {
      clearTimeout(timer);
      finish(result);
    };
    // The program cannot post arbitrary commands back to the extension.
    worker.postMessage(data.job, [
      channel.port2,
      ...Object.values(
        (data.job as { files: Record<string, ArrayBuffer> }).files,
      ),
    ]);
  };
  port.postMessage("ready");
});
