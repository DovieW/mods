import { ModIcon } from "../../../ui/mod-icon";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { domainWarningRequest } from "../adapters/client";

function Warning({ token }: { token: string }) {
  const [details, setDetails] =
    useState<Awaited<ReturnType<typeof domainWarningRequest>>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hasHistory = history.length > 1;
  const host = details?.host;

  useEffect(() => {
    void domainWarningRequest("read", { token }).then(setDetails, report);
  }, [token]);

  function report(cause: unknown) {
    setError(
      cause instanceof Error
        ? cause.message
        : "Could not complete this action.",
    );
  }

  async function act(type: string) {
    setError("");
    setBusy(true);
    try {
      const result = await domainWarningRequest(type, { token });
      if (result.url) location.replace(result.url);
      else if (type === "back" && result.ok) history.back();
    } catch (cause) {
      report(cause);
      setBusy(false);
    }
  }

  return (
    <main className="domain-warning-page">
      <header className="workspace-toolbar">
        <img src="logo48.png" width="24" height="24" alt="" />
        <span>Dovie’s Browser Mods</span>
      </header>
      <h1>
        <span className="mod-label">
          <ModIcon name="unicode-warning" size={24} />
          Unicode in this hostname
        </span>
      </h1>
      {host && (
        <>
          <p>
            Some Unicode characters look like letters from other alphabets.
            Check the hostname before continuing.
          </p>
          <dl>
            <dt>Unicode</dt>
            <dd>
              <bdi dir="ltr">
                {host.labels.map(({ value, affected }, index) => (
                  <span key={index}>
                    {index > 0 && "."}
                    {affected ? <mark>{value}</mark> : value}
                  </span>
                ))}
              </bdi>
            </dd>
            <dt>ASCII (Punycode)</dt>
            <dd>
              <bdi dir="ltr">{host.ascii}</bdi>
            </dd>
          </dl>
          <div className="inline-actions">
            <button
              className="domain-warning-back"
              disabled={busy}
              onClick={() => void act(hasHistory ? "back" : "close")}
            >
              {hasHistory ? "Go back" : "Close tab"}
            </button>
            <button disabled={busy} onClick={() => void act("dismiss")}>
              {details.incognito
                ? "Continue in this tab"
                : "Continue for this session"}
            </button>
            {!details.incognito && (
              <button disabled={busy} onClick={() => void act("always")}>
                Always allow this hostname
              </button>
            )}
          </div>
        </>
      )}
      {!host && !error && <p role="status">Checking hostname…</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!host && error && hasHistory && (
        <button
          onClick={() => {
            history.back();
          }}
        >
          Go back
        </button>
      )}
    </main>
  );
}

export function mountDomainWarning() {
  const root = document.getElementById("app");
  if (!root || window.parent !== window) return;
  createRoot(root).render(<Warning token={location.hash.slice(1)} />);
}
