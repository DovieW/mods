import { useState } from "react";
import { allowAccess } from "../adapters/panel";
import type { Access } from "../adapters/controls";

export function ScreenshotAccess({
  state,
  busy,
}: {
  state: Access | undefined;
  busy: boolean;
}) {
  const [error, setError] = useState("");
  if (!state || state.values.disabled.includes("page_screenshot")) return null;
  return (
    <div>
      <p>
        Visual questions can send visible page content to your model. For
        ongoing screenshot access Chrome requires permission to read and change
        data on all sites.
      </p>
      {state.captureGranted ? (
        <span>Screenshot access granted</span>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void allowAccess({ origins: ["<all_urls>"] }).then(
              (ok) => {
                setError(ok ? "" : "Screenshot access declined.");
              },
              () => {
                setError("Could not request screenshot access.");
              },
            )
          }
        >
          Grant screenshot access
        </button>
      )}
      {error && !state.captureGranted && <p role="alert">{error}</p>}
    </div>
  );
}

export function useScreenshotRetry() {
  const [request, setRequest] = useState<{
    host: string;
    finish: (ok: boolean) => void;
  }>();
  function ask(host: string, signal: AbortSignal) {
    return new Promise<boolean>((resolve) => {
      let done = false;
      function cancel() {
        finish(false);
      }
      function finish(ok: boolean) {
        if (done) return;
        done = true;
        signal.removeEventListener("abort", cancel);
        setRequest(undefined);
        resolve(ok && !signal.aborted);
      }
      if (signal.aborted) {
        cancel();
        return;
      }
      signal.addEventListener("abort", cancel, { once: true });
      setRequest({ host, finish });
    });
  }
  const prompt = request && (
    <section data-slot="ai-confirmation" aria-label="Screenshot access">
      <strong>Capture {request.host}?</strong>
      <p>
        Chrome needs permission to send the visible page to your model. Grant
        ongoing access to read and change data on all sites, or click the
        Browser Mods toolbar icon on this page for temporary access and retry.
      </p>
      <footer style={{ flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={() => {
            request.finish(false);
          }}
        >
          Skip
        </button>
        <button
          type="button"
          onClick={() => {
            request.finish(true);
          }}
        >
          Retry
        </button>
        <button
          type="button"
          onClick={() => {
            void allowAccess({ origins: ["<all_urls>"] }).then(
              request.finish,
              () => {
                request.finish(false);
              },
            );
          }}
        >
          Grant all sites and retry
        </button>
      </footer>
    </section>
  );
  return { ask, prompt };
}
