import { useEffect, useRef, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { packages, type Package } from "../domain/python";
import type { Controls } from "../adapters/controls";
import { installPython } from "../adapters/python-install";

export function PythonSettings({
  installed,
}: {
  installed: Controls["python"];
}) {
  const [selected, setSelected] = useState<Package[]>(
    installed?.packages ?? ["beautifulsoup4"],
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
    },
    [],
  );
  async function apply(names: Package[] | null) {
    if (pending.current) return;
    const stop = new AbortController();
    pending.current = stop;
    setBusy(true);
    setNotice(
      names === null
        ? "Removing local files…"
        : "Checking and installing selected files…",
    );
    try {
      await installPython(names, stop.signal);
      setNotice(
        names === null
          ? "Removed from this device."
          : "Ready for the next Assistant turn.",
      );
    } catch (error) {
      setNotice(
        stop.signal.aborted
          ? "Cancelled."
          : error instanceof Error
            ? error.message
            : "Could not update offline Python.",
      );
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }
  return (
    <fieldset id="assistant-python">
      <legend>Offline Python</legend>
      <p>
        {installed
          ? `Installed on this device · Pyodide ${installed.version}`
          : "Optional · about 12 MB on this device, plus packages"}
      </p>
      <p className="muted">
        The Assistant can run short scripts on cleaned text or HTML from an
        authorized tab. Scripts have no network, browser or desktop access. The
        selected AI provider receives the result. Each run starts fresh and
        stops after 10 seconds.
      </p>
      <details>
        <summary>Optional packages ({selected.length})</summary>
        {packages.map(([key, name, description]) => (
          <label key={key} className="assistant-line">
            <Checkbox
              disabled={busy}
              checked={selected.includes(key)}
              onCheckedChange={(on) => {
                setSelected((items) =>
                  on === true
                    ? [...items, key]
                    : items.filter((item) => item !== key),
                );
              }}
            />
            <span>
              <strong>{name}</strong> · {description}
            </span>
          </label>
        ))}
      </details>
      <p className="muted">
        Browser Mods downloads and verifies files from jsDelivr when you
        install. Changing packages reuses verified files and removes unused
        ones. Scripts cannot install packages.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void apply(selected)}
      >
        {installed ? "Apply or repair packages" : "Install offline Python"}
      </button>{" "}
      {busy ? (
        <button type="button" onClick={() => pending.current?.abort()}>
          Cancel
        </button>
      ) : (
        installed && (
          <button type="button" onClick={() => void apply(null)}>
            Remove Python
          </button>
        )
      )}
      {notice && <p role="status">{notice}</p>}
    </fieldset>
  );
}
