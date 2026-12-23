import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { tmpdir } from "node:os";

async function run(command: string[], options: { input?: string | Uint8Array } = {}): Promise<{ code: number; stdout: Uint8Array }> {
  const proc = Bun.spawn(command, { stdin: options.input == null ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe" });
  if (options.input != null && proc.stdin) { proc.stdin.write(options.input); proc.stdin.end(); }
  const stdout = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  if (code !== 0 && code !== 130) throw new Error(stderr.trim() || `${command[0]} failed`);
  return { code, stdout };
}

import { bridge } from "./bridge";

const root = dirname(process.execPath);
const bundled = process.platform === "linux" && existsSync(join(root, "release.json"));

export function feedbackScript(): string | undefined {
  if (!bundled) return;
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const script = join(root, "platforms/linux/scripts/screenshot-feedback");
  if (existsSync(join(config, "mods/screenshot-feedback.json")) && existsSync(script)) return script;
}

export async function feedback(kind: "text" | "captured"): Promise<void> {
  const script = feedbackScript();
  if (!script) return;
  try {
    // A oneshot service stops all children on exit. Keep the cue alive only
    // after the result is already usable, without delaying the clipboard.
    await Bun.spawn([script, kind], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited;
  } catch { /* An optional cue cannot change the outcome of the operation. */ }
}

async function nativeRegion(): Promise<Uint8Array | null | undefined> {
  if (!bundled || !process.env.WAYLAND_DISPLAY) return;
  const data = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
  const executable = join(root, "mods-kde-capture");
  if (!existsSync(join(data, "applications/io.github.doview.mods.capture.desktop")) || !existsSync(executable)) return;
  const proc = Bun.spawn([executable, "region"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const bytes = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
  const code = await proc.exited;
  if (code === 4) return null;
  if (code === 3 || code === 127) return;
  if (code || bytes.length < 45 || !Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    throw Error("The selection could not be captured.");
  return bytes;
}

export async function captureRegion(): Promise<Uint8Array | null> {
  if (process.platform === "win32") {
    const proc = Bun.spawn(bridge("capture"), { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const data = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
    if (await proc.exited !== 0) throw new Error("Could not capture a region.");
    return data.length ? data : null;
  }
  const native = await nativeRegion();
  if (native !== undefined) return native;
  const directory = await mkdtemp(join(tmpdir(), "luna-ocr-"));
  const path = join(directory, "capture.png");
  try {
    const proc = Bun.spawn(captureRegionCommand(path), {
      env: { ...process.env, QT_QPA_PLATFORM: "wayland" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const code = await proc.exited;
    if (code !== 0 || !(await Bun.file(path).exists())) return null;
    return new Uint8Array(await Bun.file(path).arrayBuffer());
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export function captureRegionCommand(path: string): string[] {
  return ["flameshot", "gui", "--path", path, "--accept-on-select"];
}

export async function copyText(text: string): Promise<void> { await run(process.platform === "win32" ? bridge("copy") : ["wl-copy", "--type", "text/plain;charset=utf-8"], { input: text }); }
export function notificationCommand(body: string): string[] {
  return [
    "notify-send",
    "--app-name=Screenshot Tools",
    "--transient",
    "--expire-time=2000",
    "--hint=string:x-canonical-private-synchronous:luna-ocr",
    "Screenshot Tools",
    body,
  ];
}
export async function notify(body: string): Promise<void> { if (process.platform !== "win32") await run(notificationCommand(body)); }
export async function commandAvailable(command: string): Promise<boolean> { try { return (await run(["sh", "-c", `command -v "$1" >/dev/null`, "sh", command])).code === 0; } catch { return false; } }
