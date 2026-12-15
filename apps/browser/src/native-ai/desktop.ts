import { Buffer } from "node:buffer";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:process";
import { promisify } from "node:util";
import { meetingPcmFrame, meetingSampleRate } from "../contracts/meeting-audio";
import { AiFailure } from "./protocol";

const exec = promisify(execFile);

function command(name: string) {
  return (
    ["/usr/bin/", "/home/linuxbrew/.linuxbrew/bin/"]
      .map((folder) => folder + name)
      .find((path) => existsSync(path)) ?? name
  );
}

export async function startDesktop(
  signal: AbortSignal,
  audio: (pcm: Buffer) => void,
) {
  if (platform !== "linux") throw new AiFailure("desktop_audio_unavailable");
  const sink = await exec(command("pactl"), ["get-default-sink"], {
    signal,
    timeout: 4000,
    maxBuffer: 4096,
  }).then(
    ({ stdout }) => stdout.trim(),
    () => "",
  );
  if (!/^[\w.-]{1,250}$/.test(sink))
    throw new AiFailure("desktop_audio_unavailable");
  signal.throwIfAborted();
  const recorder = spawn(
    command("parec"),
    [
      "--device=" + sink + ".monitor",
      "--raw",
      "--format=s16le",
      `--rate=${meetingSampleRate}`,
      "--channels=1",
      "--latency-msec=50",
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const outcome = Promise.withResolvers<number | null>();
  const started = Promise.withResolvers<undefined>();
  let data: Buffer = Buffer.alloc(0);
  let stopping = false;
  const size = meetingPcmFrame * 2;
  const kill = () => {
    stopping = true;
    recorder.kill();
  };
  signal.addEventListener("abort", kill, { once: true });
  recorder.once("spawn", () => {
    started.resolve(undefined);
  });
  recorder.once("error", () => {
    started.reject(new AiFailure("desktop_audio_unavailable"));
    outcome.resolve(null);
  });
  recorder.stdout.on("data", (chunk: Buffer) => {
    try {
      data = data.length ? Buffer.concat([data, chunk]) : chunk;
      while (data.length >= size) {
        audio(data.subarray(0, size));
        data = data.subarray(size);
      }
    } catch {
      recorder.kill();
    }
  });
  recorder.once("close", (code) => {
    signal.removeEventListener("abort", kill);
    outcome.resolve(code);
  });
  try {
    await started.promise;
  } catch (failure) {
    kill();
    throw failure;
  }
  return {
    done: outcome.promise.then(() => stopping),
    async stop(flush: boolean) {
      kill();
      await outcome.promise;
      if (flush && data.length >= 2)
        audio(data.subarray(0, data.length - (data.length % 2)));
      data = Buffer.alloc(0);
    },
    flush() {
      if (data.length < 2) return;
      const end = data.length - (data.length % 2);
      audio(data.subarray(0, end));
      data = data.subarray(end);
    },
  };
}
