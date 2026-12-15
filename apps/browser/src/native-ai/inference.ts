import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { Buffer } from "node:buffer";
import { AiFailure } from "./protocol";

// The packaged companion submits operations to its sibling runtime, never to a URL supplied by Chrome.
export async function operation(data: object, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const root = dirname(process.execPath);
  const runtime = join(
    root,
    "runtime",
    process.platform === "win32" ? "python.exe" : "bin/python3",
  );
  const raw = await new Promise<string>((resolve, reject) => {
    const proc = execFile(
      runtime,
      ["-I", "-B", "-X", "utf8", join(root, "ui", "inference.py"), "audio"],
      {
        signal,
        timeout: 45000,
        maxBuffer: 4_000_000,
        windowsHide: true,
        encoding: "utf8",
      },
      (error, output) => {
        if (error) reject(new AiFailure("openai_unavailable"));
        else resolve(output);
      },
    );
    proc.stdin?.on("error", () => {
      reject(new AiFailure("openai_unavailable"));
    });
    proc.stdin?.end(JSON.stringify(data));
  });
  return JSON.parse(raw) as Record<string, unknown>;
}

export async function audioFetch(input: RequestInfo | URL, init?: RequestInit) {
  const req = new Request(input, init);
  let data: object;
  if (req.url.endsWith("/audio/transcriptions")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!file || typeof file === "string")
      throw new AiFailure("invalid_request");
    data = {
      task: "transcribe",
      model: form.get("model"),
      format: file.name.split(".").pop(),
      audio: Buffer.from(await file.arrayBuffer()).toString("base64"),
    };
  } else if (req.url.endsWith("/responses")) {
    const body = (await req.json()) as { model: string };
    data = { task: "summary", model: body.model, body };
  } else throw new AiFailure("invalid_request");
  return Response.json(await operation(data, req.signal));
}
