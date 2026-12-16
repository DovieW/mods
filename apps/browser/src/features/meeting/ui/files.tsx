import { useEffect, useRef, useState } from "react";
import { voiceNoteFormat } from "../../../contracts/voice-notes";
import { prepareRecording } from "../adapters/recording";
import { saveTranscript } from "../adapters/library";
import { policies } from "../adapters/policy";
import type { Run } from "./setup";

export function Files({
  profile,
  run,
  busy,
}: {
  profile: string;
  run: Run;
  busy: boolean;
}) {
  const [file, select] = useState<File>();
  const [text, show] = useState("");
  const [active, set] = useState(false);
  const task = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      task.current?.abort();
    },
    [],
  );
  async function start() {
    const format = file?.name.split(".").pop()?.toLowerCase();
    if (
      !file ||
      !voiceNoteFormat(format) ||
      !file.size ||
      file.size > 25 * 1024 * 1024
    )
      throw Error("Choose a supported recording up to 25 MB.");
    const control = new AbortController();
    task.current = control;
    set(true);
    try {
      const policy = (await policies(profile)).file;
      const transcribe = await prepareRecording(
        profile,
        policy,
        control.signal,
      );
      control.signal.throwIfAborted();
      const result = await transcribe(file, format);
      control.signal.throwIfAborted();
      show(result);
      await saveTranscript(
        "file",
        profile,
        policy,
        result,
        file,
        file.name,
        format,
      );
    } finally {
      task.current = undefined;
      set(false);
    }
  }
  return (
    <details>
      <summary>Transcribe a file</summary>
      <div className="column">
        <small>
          Up to 25 MB. Uses the Files account and history settings above.
        </small>
        <input
          aria-label="Recording file"
          type="file"
          disabled={busy}
          accept=".wav,.webm,.ogg,.m4a,.mp3,.flac"
          onChange={(e) => {
            select(e.currentTarget.files?.[0]);
            show("");
          }}
        />
        {active ? (
          <button
            onClick={() => {
              task.current?.abort();
            }}
          >
            Cancel transcription
          </button>
        ) : (
          <button
            disabled={busy || !file}
            onClick={() => {
              run(start);
            }}
          >
            Transcribe file
          </button>
        )}
        {text && (
          <textarea
            readOnly
            value={text}
            rows={6}
            aria-label="File transcript"
          />
        )}
      </div>
    </details>
  );
}
