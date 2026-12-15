import { ModIcon } from "../../../ui/mod-icon";
import { useState } from "react";
import { Crop, Download, X } from "lucide-react";
import { createRoot } from "react-dom/client";
import type { CapturePanel } from "../../../contracts/full-page-screenshot";
import { screenshotAction, type Reply } from "../adapters/full-page-ui";

function Result({ info }: { info: CapturePanel }) {
  const [feedback, setFeedback] = useState<Reply>({ status: info.status });
  const [layout, setLayout] = useState("screenshot-pdf");
  const [busy, setBusy] = useState(false);
  function run(action: string) {
    setBusy(true);
    if (action === "screenshot-pdf" || action === "print-pdf")
      setFeedback({ status: "Saving PDF…" });
    void screenshotAction(info.id, action)
      .then(setFeedback, () => {
        setFeedback({
          status: "The screenshot action could not be completed.",
        });
      })
      .finally(() => {
        setBusy(false);
      });
  }
  return (
    <main style={{ padding: 16 }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <h1>
          <span className="mod-label">
            <ModIcon name="screenshots" size={24} />
            Full-page screenshot
          </span>
        </h1>
        <button
          type="button"
          aria-label="Dismiss screenshot actions"
          onClick={() => {
            window.close();
          }}
        >
          <X size={16} />
        </button>
      </header>
      <p role="status">{feedback.status}</p>
      {info.phase === "retry" && (
        <button
          disabled={busy}
          onClick={() => {
            run("retry");
          }}
        >
          Try scroll and stitch
        </button>
      )}
      {info.phase === "ready" && (
        <div className="popup-mini-actions">
          <label className="field result-pdf-layout">
            PDF layout
            <select
              aria-label="PDF layout"
              value={layout}
              onChange={(event) => {
                setLayout(event.currentTarget.value);
              }}
            >
              <option value="screenshot-pdf">Screenshot appearance</option>
              <option value="print-pdf">Searchable print layout</option>
            </select>
          </label>
          <button
            disabled={busy}
            onClick={() => {
              run(layout);
            }}
          >
            <Download size={16} /> Save PDF &amp; copy path
          </button>
          <button
            disabled={busy}
            onClick={() => {
              run("editor");
            }}
          >
            <Crop size={16} /> Open crop editor
          </button>
        </div>
      )}
      {feedback.copyPath && (
        <button
          disabled={busy}
          onClick={() => {
            run("copy-path");
          }}
        >
          Copy saved path
        </button>
      )}
      {feedback.printDialog && (
        <button
          disabled={busy}
          onClick={() => {
            run("print-dialog");
          }}
        >
          Open Chrome print dialog
        </button>
      )}
    </main>
  );
}

export function mountFullPageResult(info: CapturePanel) {
  const app = document.getElementById("app");
  if (!app) return;
  document.body.classList.add("popup");
  const root = createRoot(app);
  root.render(<Result info={info} />);
  window.addEventListener(
    "pagehide",
    () => {
      root.unmount();
    },
    { once: true },
  );
}
