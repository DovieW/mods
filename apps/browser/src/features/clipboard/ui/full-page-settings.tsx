import { useEffect, useState } from "react";
import { Select } from "../../../ui/select";
import {
  allowScreenshotDownloads,
  hasScreenshotDownloads,
} from "../adapters/full-page-ui";
import {
  captureModes,
  captureOutputs,
  type CaptureMode,
  type CaptureOutput,
} from "../../../contracts/full-page-screenshot";

export function FullPageSettings({
  mode,
  output,
  setMode,
  setOutput,
  visibleShortcut,
  shortcut,
  editShortcut,
}: {
  mode: CaptureMode;
  output: CaptureOutput;
  setMode: (mode: CaptureMode) => void;
  setOutput: (output: CaptureOutput) => void;
  visibleShortcut: string;
  shortcut: string;
  editShortcut: () => void;
}) {
  const [downloadAccess, setDownloadAccess] = useState<boolean>();
  const [accessError, setAccessError] = useState("");
  useEffect(() => {
    let active = true;
    void hasScreenshotDownloads()
      .then((granted) => {
        if (active) setDownloadAccess(granted);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return (
    <fieldset className="settings-group">
      <legend>Full-page capture</legend>
      <p>
        Choose how Capture full page works from the command palette, toolbar or
        shortcut.
      </p>
      <div className="settings-field-grid">
        <div className="field">
          <label htmlFor="full-page-capture-method">Capture method</label>
          <Select
            id="full-page-capture-method"
            value={mode}
            options={[
              ["auto", "Automatic"],
              ["fast", "Fast"],
              ["scroll", "Scroll and stitch"],
            ]}
            onValueChange={(value) => {
              const next = captureModes.find((entry) => entry === value);
              if (next) setMode(next);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="full-page-output">After capture</label>
          <Select
            id="full-page-output"
            value={output}
            options={[
              ["actions", "Copy and show actions"],
              ["quiet", "Copy quietly"],
              ["editor", "Open crop editor"],
            ]}
            onValueChange={(value) => {
              const next = captureOutputs.find((entry) => entry === value);
              if (next) setOutput(next);
            }}
          />
        </div>
      </div>
      <p className="muted">
        Automatic uses fast capture when possible and scrolls through long
        panels or lazy-loaded content. Fast capture and retries for a clipped
        image briefly use Chrome’s debugger.
      </p>
      {!shortcut &&
      visibleShortcut.replaceAll(" ", "").toLowerCase() === "alt+shift+s" ? (
        <p>
          Chrome currently uses <kbd>{visibleShortcut}</kbd> for the visible
          area only. To use it for full pages, move the visible screenshot to{" "}
          <kbd>Alt+S</kbd> first.
        </p>
      ) : visibleShortcut ? (
        <p className="muted">
          Visible area only <kbd>{visibleShortcut}</kbd>
        </p>
      ) : null}
      <div className="settings-actions">
        <span>
          {shortcut ? "Capture full page" : "Suggested shortcut"}{" "}
          <kbd>{shortcut || "Alt+Shift+S"}</kbd>
        </span>
        <button type="button" onClick={editShortcut}>
          {shortcut ? "Change capture shortcut" : "Assign capture shortcut"}
        </button>
      </div>
      {downloadAccess === false && (
        <details className="settings-disclosure">
          <summary>Download access</summary>
          <p className="muted">
            Browser Mods asks for access when you save a PDF or PNG. You can
            also grant access here.
          </p>
          <button
            type="button"
            onClick={() => {
              setAccessError("");
              void allowScreenshotDownloads()
                .then((granted) => {
                  setDownloadAccess(granted);
                  if (!granted) setAccessError("Download access was declined.");
                })
                .catch(() => {
                  setAccessError("Download access could not be requested.");
                });
            }}
          >
            Allow PDF and PNG downloads
          </button>
          {accessError && <p role="alert">{accessError}</p>}
        </details>
      )}
      {downloadAccess === true && (
        <p className="muted">PDF and PNG downloads allowed.</p>
      )}
    </fieldset>
  );
}
