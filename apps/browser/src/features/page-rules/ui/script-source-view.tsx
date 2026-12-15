import { useEffect, useRef, useState } from "react";
import type { ScriptPage } from "../adapters/inspect";
import {
  readScriptSource,
  requestScriptAccess,
  scriptOrigin,
  type ScriptRow,
} from "../adapters/script-source";

export function ScriptSourceView({
  page,
  documentId,
  row,
  name,
  stale,
}: {
  page: ScriptPage;
  documentId: string;
  row: ScriptRow;
  name: string;
  stale: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | undefined>(undefined);
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");

  function reset() {
    active.current?.abort();
    active.current = undefined;
    setText("");
    setStatus("");
  }

  useEffect(() => {
    if (stale) dialog.current?.close();
    return () => active.current?.abort();
  }, [stale]);

  async function view() {
    const panel = dialog.current;
    if (!panel || panel.open) return;
    reset();
    const request = new AbortController();
    active.current = request;
    setStatus("Loading source…");
    panel.showModal();
    try {
      if (
        row.type === "external" &&
        !(await requestScriptAccess([scriptOrigin(row.url)]))
      )
        throw Error("Script host access was declined.");
      const result = await readScriptSource(
        page,
        documentId,
        row,
        request.signal,
      );
      setText(result.text);
      setStatus("");
    } catch (error) {
      if (!request.signal.aborted)
        setStatus(
          error instanceof Error
            ? error.message
            : "Could not read the script source.",
        );
    }
  }

  async function copy() {
    const request = active.current;
    try {
      await navigator.clipboard.writeText(text);
      if (!request?.signal.aborted) setStatus("Source copied.");
    } catch {
      if (!request?.signal.aborted)
        setStatus(
          "Could not copy source. You can select the text in the viewer.",
        );
    }
  }

  return (
    <>
      <button type="button" disabled={stale} onClick={() => void view()}>
        View source
      </button>
      {row.type === "external" && (
        <a href={row.url} target="_blank" rel="noopener noreferrer">
          Open script URL
        </a>
      )}
      <dialog
        ref={dialog}
        className="script-source-view"
        aria-label={`Source for ${name}`}
        onClose={reset}
      >
        <header>
          <h4>{name}</h4>
          <div className="settings-actions">
            <button type="button" disabled={!text} onClick={() => void copy()}>
              Copy source
            </button>
            <button type="button" onClick={() => dialog.current?.close()}>
              Close
            </button>
          </div>
        </header>
        {row.type === "external" && <p className="muted">{row.url}</p>}
        {status && <p role="status">{status}</p>}
        {text && (
          <pre aria-label="Script source" tabIndex={0}>
            {text}
          </pre>
        )}
      </dialog>
    </>
  );
}
