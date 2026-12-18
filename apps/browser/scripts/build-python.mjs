import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { build } from "esbuild";

// Package the loader in the signed extension. The sandbox never downloads
// anything. Settings installs verified Wasm, stdlib and selected wheels.
export async function buildPython() {
  const out = ".output/chrome-mv3/";
  const root = "node_modules/pyodide/";
  const json = async (name) => JSON.parse(await readFile(root + name, "utf8"));
  const { version } = await json("package.json");
  const { info, packages } = await json("pyodide-lock.json");
  const selected = {};
  function add(name) {
    const pkg = packages[name];
    if (selected[name]) return;
    if (
      !pkg ||
      !/^[\w.-]+\.whl$/.test(pkg.file_name) ||
      !/^[a-f0-9]{64}$/.test(pkg.sha256)
    )
      throw Error("Review Python dependencies for " + name);
    selected[name] = pkg;
    pkg.depends.forEach(add);
  }
  for (const name of [
    "beautifulsoup4",
    "html5lib",
    "python-dateutil",
    "regex",
    "lxml",
  ])
    add(name);
  const core = {};
  for (const name of ["pyodide.asm.wasm", "python_stdlib.zip"])
    core[name] = createHash("sha256")
      .update(await readFile(root + name))
      .digest("hex");
  await writeFile(
    out + "python-assets.json",
    JSON.stringify({ version, core, info, packages: selected }),
  );
  await writeFile(
    out + "python-frame.html",
    '<!doctype html><meta charset="utf-8"><title>Offline Python</title><script src="python-frame.js"></script>',
  );
  for (const name of ["python-frame", "python-worker"]) {
    await build({
      entryPoints: ["src/features/assistant/adapters/" + name + ".ts"],
      outfile: out + name + ".js",
      bundle: true,
      minify: true,
      target: "chrome127",
      format: "iife",
      define: { "import.meta.url": "location.href" },
      platform: "browser",
      external: ["node:*", "ws"],
      legalComments: "eof",
    });
  }
}
