import { createInterface } from "node:readline";
import { Readable } from "node:stream";

export async function runQtDialog(
  title: string,
  script: string,
  initial: object,
  handleMessage: (message: unknown, signal: AbortSignal) => Promise<object>,
): Promise<void> {
  if (process.platform !== "win32" && !process.env.WAYLAND_DISPLAY && !process.env.DISPLAY && !process.env.QT_QPA_PLATFORM) {
    throw new Error(`${title} requires a graphical desktop session.`);
  }

  const child = Bun.spawn([process.env.MODS_PYTHON ?? "python3", "-I", "-X", "utf8", "-u", "-c", script], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  const errors = new Response(child.stderr).text();
  const lines = createInterface({ input: Readable.from(child.stdout), crlfDelay: Infinity });
  const abort = new AbortController();
  void child.exited.then(() => abort.abort());

  function reply(value: object) {
    if (abort.signal.aborted) return;
    child.stdin.write(JSON.stringify(value) + "\n");
    child.stdin.flush();
  }

  try {
    reply(initial);
    for await (const line of lines) {
      try {
        reply(await handleMessage(JSON.parse(line), abort.signal));
      } catch (error) {
        reply({ error: error instanceof Error ? error.message : `${title} failed.` });
      }
    }
  } finally {
    child.stdin.end();
  }
  if (await child.exited !== 0) {
    throw new Error((await errors).trim() || `The ${title} window closed unexpectedly.`);
  }
}
