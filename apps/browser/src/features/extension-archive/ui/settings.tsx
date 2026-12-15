import { useEffect, useRef, useState } from "react";
import { Input } from "../../../ui/input";
import {
  allowStoreDownload,
  publishedArchive,
  storeId,
} from "../adapters/store";
import { maxArchiveBytes } from "../domain/limits";
import { exportArchive } from "../adapters/archive";

export function ExtensionArchiveSettings() {
  const [url, setUrl] = useState("");
  const [state, setState] = useState<{ message: string; error?: boolean }>();
  const operation = useRef<AbortController | undefined>(undefined);
  const busy = state?.message === "Preparing ZIP…";
  useEffect(() => () => operation.current?.abort(), []);

  async function run(read: (signal: AbortSignal) => Promise<Uint8Array>) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setState({ message: "Preparing ZIP…" });
    try {
      const bytes = await read(
        AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
      );
      if (controller.signal.aborted) return;
      const archive = await exportArchive(bytes, controller.signal);
      const href = URL.createObjectURL(
        new Blob([new Uint8Array(archive.bytes)], { type: "application/zip" }),
      );
      const link = document.createElement("a");
      link.href = href;
      link.download = archive.name;
      link.click();
      setTimeout(() => {
        URL.revokeObjectURL(href);
      }, 1000);
      setState({ message: `Saved ${archive.name}.` });
    } catch (reason) {
      if (!controller.signal.aborted)
        setState({
          error: true,
          message:
            reason instanceof Error
              ? reason.message
              : "Could not prepare the archive.",
        });
    } finally {
      operation.current = undefined;
    }
  }
  return (
    <section id="extension-archive" tabIndex={-1}>
      <p>
        Save a versioned ZIP with the extension files at the root. A Store URL
        downloads the public version available to this Chrome.
      </p>
      <label className="field">
        Local CRX or ZIP
        <Input
          type="file"
          accept=".crx,.zip"
          disabled={busy}
          onChange={(event) => {
            const file = event.currentTarget.files?.item(0);
            event.currentTarget.value = "";
            if (file)
              void run(async () => {
                if (file.size > maxArchiveBytes)
                  throw Error("Choose an archive smaller than 64 MB.");
                return new Uint8Array(await file.arrayBuffer());
              });
          }}
        />
      </label>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const id = storeId(url);
          if (!id) {
            setState({
              error: true,
              message: "Enter a Chrome Web Store extension or theme URL.",
            });
            return;
          }
          void run(async (signal) => {
            if (!(await allowStoreDownload()))
              throw Error("Grant access to download the Store package.");
            return publishedArchive(id, signal);
          });
        }}
      >
        <label className="field">
          Chrome Web Store URL
          <Input
            required
            type="url"
            value={url}
            disabled={busy}
            onChange={(event) => {
              setUrl(event.target.value);
            }}
          />
        </label>
        <button disabled={busy} type="submit">
          Download versioned ZIP
        </button>
      </form>
      {state && <p role={state.error ? "alert" : "status"}>{state.message}</p>}
    </section>
  );
}
