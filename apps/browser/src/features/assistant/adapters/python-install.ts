import { sha256 } from "../../../platform/crypto/sha256";
import { controls, saveControls } from "./controls";
import type { Package } from "../domain/python";

type Assets = {
  version: string;
  core: Record<string, string>;
  info: Record<string, string>;
  packages: Record<
    string,
    { file_name: string; sha256: string; depends: string[] }
  >;
};
type Files = Record<string, ArrayBuffer>;
const key = "mods.assistant.python";
const readAssets = async () =>
  (await (
    await fetch(chrome.runtime.getURL("python-assets.json"))
  ).json()) as Assets;

function manifest(assets: Assets, names: Package[]) {
  const digests = { ...assets.core };
  const use = (name: string) => {
    const pkg = assets.packages[name];
    if (!pkg) throw Error("Unknown Python package.");
    if (Object.hasOwn(digests, pkg.file_name)) return;
    digests[pkg.file_name] = pkg.sha256;
    pkg.depends.forEach(use);
  };
  names.forEach(use);
  return digests;
}

async function store(files?: Files | null) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(key, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("installation");
    open.onsuccess = () => {
      resolve(open.result);
    };
    open.onerror = () => {
      reject(Error("Offline Python storage unavailable."));
    };
  });
  try {
    return await new Promise<Files>((resolve, reject) => {
      const tx = db.transaction(
        "installation",
        files === undefined ? "readonly" : "readwrite",
      );
      const area = tx.objectStore("installation");
      const read = files === undefined ? area.get(key) : null;
      if (files === null) area.delete(key);
      else if (files) area.put(files, key);
      tx.oncomplete = () => {
        resolve((read?.result ?? {}) as Files);
      };
      tx.onabort = () => {
        reject(Error("Check available storage and try again."));
      };
    });
  } finally {
    db.close();
  }
}

// Only user-initiated installation can fetch resources. Each file name and
// expected digest comes from the signed extension, never from a tool request.
async function download(version: string, name: string, signal: AbortSignal) {
  const url = "https://cdn.jsdelivr.net/pyodide/v" + version + "/full/" + name;
  const response = await fetch(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    cache: "no-store",
    signal,
  });
  if (!response.ok || !response.body)
    throw Error("Could not download " + name + ".");
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 12 * 1024 * 1024) {
      await reader.cancel();
      throw Error("Unexpected file size for " + name + ".");
    }
    chunks.push(value);
  }
  return new Blob(chunks).arrayBuffer();
}

export async function installPython(
  request: Package[] | null,
  signal: AbortSignal,
) {
  await navigator.locks.request(key, { signal }, async () => {
    if (request === null) {
      await saveControls({ python: null });
      await store(null);
      return;
    }
    const assets = await readAssets();
    const current = await store();
    const next: Files = {};
    const names = [...new Set(request)];
    const stop = new AbortController();
    const timeout = AbortSignal.any([
      signal,
      stop.signal,
      AbortSignal.timeout(120000),
    ]);
    try {
      await Promise.all(
        Object.entries(manifest(assets, names)).map(async ([name, hash]) => {
          const existing = current[name];
          if (existing && (await sha256(existing)) === hash) {
            next[name] = existing;
            return;
          }
          const data = await download(assets.version, name, timeout);
          if ((await sha256(data)) !== hash)
            throw Error("Checksum did not match for " + name + ".");
          next[name] = data;
        }),
      );
      timeout.throwIfAborted();
      await store(next);
      try {
        await saveControls({
          python: { version: assets.version, packages: names },
        });
      } catch (e) {
        await store(current);
        throw e;
      }
    } finally {
      stop.abort();
    }
  });
}

export async function pythonResources() {
  const [{ values }, { version, info, packages, ...rest }, cached] =
    await Promise.all([controls(), readAssets(), store()]);
  if (!values.python || values.python.version !== version)
    throw Error(
      "Install the current offline Python version in Assistant settings.",
    );
  const names = values.python.packages;
  const files: Files = {};
  for (const [file, digest] of Object.entries(
    manifest({ version, info, packages, ...rest }, names),
  )) {
    const data = cached[file];
    if (!data || (await sha256(data)) !== digest)
      throw Error(
        "Repair Python in Assistant settings. A required file is missing or damaged.",
      );
    files[file] = data;
  }
  return { files, lock: JSON.stringify({ info, packages }), packages: names };
}
