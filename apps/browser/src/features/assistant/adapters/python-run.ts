import { pythonResult } from "../domain/python";
import type { PythonJob } from "./python-worker";
import { pythonResources } from "./python-install";

// Use a fresh opaque sandbox and a single private MessagePort per invocation.
// No runtime messaging, page access, storage, fetch or other API is proxied.
export async function runPython(
  input: Pick<PythonJob, "page" | "parameter" | "code">,
  signal: AbortSignal,
) {
  return navigator.locks.request(
    "mods.assistant.python",
    { signal },
    async () => {
      const resources = await pythonResources();
      const worker = await (
        await fetch(chrome.runtime.getURL("python-worker.js"), { signal })
      ).arrayBuffer();
      signal.throwIfAborted();
      const job: PythonJob = { ...input, ...resources };
      const frame = document.createElement("iframe");
      frame.hidden = true;
      frame.src = chrome.runtime.getURL("python-frame.html");
      const { port1, port2 } = new MessageChannel();
      const abort = AbortSignal.any([signal, AbortSignal.timeout(13000)]);
      let sent = false;
      try {
        const result = await new Promise<unknown>((resolve, reject) => {
          abort.onabort = () => {
            reject(
              Error(
                signal.aborted
                  ? "Python stopped."
                  : "Python took too long to run.",
              ),
            );
          };
          frame.onload = () => {
            frame.onload = null;
            frame.contentWindow?.postMessage("offline-python", "*", [port2]);
          };
          port1.onmessage = ({ data }) => {
            if (!sent && data === "ready") {
              sent = true;
              port1.postMessage({ worker, job }, [
                worker,
                ...Object.values(job.files),
              ]);
            } else if (sent) resolve(data);
          };
          document.body.appendChild(frame);
        });
        abort.throwIfAborted();
        return { ...pythonResult.parse(result), packages: resources.packages };
      } finally {
        abort.onabort = null;
        port1.close();
        port2.close();
        frame.remove();
      }
    },
  );
}
