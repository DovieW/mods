import { loadPyodide } from "pyodide";
import createPyodideModule from "pyodide/pyodide.asm.mjs";

export type PythonJob = {
  files: Record<string, ArrayBuffer>;
  lock: string;
  packages: string[];
  page: string;
  parameter: string;
  code: string;
};

async function run({
  files,
  lock,
  packages,
  page,
  parameter,
  code,
}: PythonJob) {
  // The worker inherits connect-src 'none'. Resolve only in-memory resources
  // already verified by the installer. Do not keep a network fallback.
  const indexURL = "https://offline.invalid/";
  globalThis.fetch = (input) => {
    const url = input instanceof Request ? input.url : String(input);
    const name = url.slice(indexURL.length);
    if (!url.startsWith(indexURL) || !Object.hasOwn(files, name))
      return Promise.reject(
        Error("Offline. Install optional packages in Assistant settings."),
      );
    return Promise.resolve(
      new Response(files[name], {
        headers: {
          "Content-Type": name.endsWith(".wasm")
            ? "application/wasm"
            : "application/octet-stream",
        },
      }),
    );
  };
  const py = await loadPyodide({
    indexURL,
    packageBaseUrl: indexURL,
    lockFileContents: lock,
    createPyodideModule,
    jsglobals: Object.create(null) as object,
    stdin: () => null,
    stdout: () => {},
    stderr: () => {},
  });
  if (packages.length) {
    const failures: string[] = [];
    await py.loadPackage(packages, {
      messageCallback: () => {},
      errorCallback: (message) => {
        failures.push(message);
      },
    });
    if (failures.length) throw Error("A package failed to load.");
  }
  const globals = py.globals as import("pyodide/ffi").PyDict;
  // Take the syntax tree before exposing tab content or running any user code.
  globals.set("_source", code);
  let normalized = "";
  try {
    const parsed: unknown = py.runPython(
      "__import__('ast').unparse(__import__('ast').parse(_source))",
    );
    if (typeof parsed === "string" && parsed.length <= 3000)
      normalized = parsed;
  } catch {
    // Syntax errors are reported by the normal execution path.
  }
  globals.delete("_source");
  let output = "";
  const append = (line: string) => {
    if (output.length <= 16000) output += line.slice(0, 16001) + "\n";
  };
  py.setStdout({ batched: append });
  py.setStderr({ batched: append });
  globals.set("page", page);
  globals.set("parameter", parameter);
  // Runs in a fresh interpreter. No page or parameter is interpolated into source.
  try {
    const result: unknown = py.runPython(code);
    if (result !== undefined && result !== null) {
      globals.set("_result", result);
      const display: unknown = py.runPython("str(_result)[:16001]");
      if (typeof display === "string") append(display);
    }
    return {
      normalized,
      output: output.slice(0, 16000).trimEnd(),
      truncated: output.length > 16000,
    };
  } catch (e) {
    return {
      error:
        e instanceof Error
          ? e.message.slice(-1600)
          : "Python could not run this script.",
    };
  }
}

globalThis.addEventListener(
  "message",
  (event: MessageEvent<PythonJob>) => {
    const port = event.ports[0];
    if (!port) return;
    const send = port.postMessage.bind(port);
    void run(event.data)
      .then((result) => {
        send(result);
      })
      .catch(() => {
        send({
          error:
            "Python could not load its local files. Check the installation.",
        });
      });
  },
  { once: true },
);
