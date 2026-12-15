import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

// Installed engines also check grants when called without the compatibility shim.
const root = dirname(process.execPath);
const installed = join(root, "ui", "screenshot_bridge.py");
const windows = process.platform === "win32";
const runtime = join(root, "runtime", windows ? "python.exe" : "bin/python3");
const bundled = existsSync(join(root, "release.json"));

export function bridge(action: "capture" | "copy" | "check", ...args: string[]): string[] {
  const path = bundled ? installed : process.env.MODS_SCREENSHOT_BRIDGE;
  if (!path) throw new Error("Use the installed Screenshot Tools command.");
  return [bundled ? runtime : (process.env.MODS_PYTHON ?? "python3"), "-I", "-B", "-X", "utf8", path, action, ...args];
}

export async function checkGrant(provider: string): Promise<void> {
  // Standalone source tests have no Desktop credential store.
  if (!bundled && !process.env.MODS_SCREENSHOT_BRIDGE) return;
  const proc = Bun.spawn(bridge("check", provider), {
    stdin: "ignore", stdout: "ignore", stderr: "ignore",
  });
  if (await proc.exited !== 0) throw new Error("Allow Screenshot Tools access in AI Providers before submitting.");
}


export const managed = bundled || Boolean(process.env.MODS_SCREENSHOT_BRIDGE);
export function managedFetch(alias: string): typeof fetch {
  return (async (_url: unknown, init: RequestInit) => {
    const args = bridge("check");
    args[args.length - 2] = join(dirname(args[args.length - 2]!), "inference.py");
    args[args.length - 1] = "screenshot";
    const body = JSON.parse(String(init.body));
    init.signal?.throwIfAborted();
    const proc = Bun.spawn(args, {
      stdin: new Blob([JSON.stringify({alias, body, task: process.env.MODS_SCREENSHOT_TASK || "ocr"})]),
      stdout: "pipe", stderr: "ignore"
    });
    const cancel = () => proc.kill();
    init.signal?.addEventListener("abort", cancel, {once:true});
    try {
      const output = await new Response(proc.stdout).text();
      if (await proc.exited !== 0) throw new Error("Check this model and its access in Desktop Mods.");
      return new Response(output,{headers:{"content-type":"application/json"}});
    } finally {
      init.signal?.removeEventListener("abort",cancel);
    }
  }) as typeof fetch;
}
