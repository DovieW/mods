import { useEffect, useState } from "react";
import { allowDesktopHelper, desktopHelperStatus } from "../adapters/settings";

export function DesktopMoveSettings() {
  const [status, setStatus] =
    useState<Awaited<ReturnType<typeof desktopHelperStatus>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void desktopHelperStatus().then(
      (value) => {
        if (current) setStatus(value);
      },
      () => {
        if (current) setError("Could not check desktop helper access.");
      },
    );
    return () => {
      current = false;
    };
  }, []);
  async function check() {
    setBusy(true);
    setError("");
    try {
      if (status?.access === false && !(await allowDesktopHelper()))
        throw Error("Desktop helper access was declined.");
      setStatus(await desktopHelperStatus());
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not check the desktop helper.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section id="virtual-desktop-moves" tabIndex={-1}>
      <p>
        Move the active tab into an existing Chrome window on the desktop to the
        left or right. Set both keys in{" "}
        <a href="#Keyboard%20shortcuts">Keyboard shortcuts</a>.
      </p>
      <p className="muted">
        Requires Browser Mods desktop helper 0.4.7 or later on KDE Plasma or
        Windows. The destination must have a Chrome window in the same profile
        and browsing mode.
      </p>
      <button
        type="button"
        disabled={busy || !status}
        onClick={() => {
          void check();
        }}
      >
        {status?.access ? "Check desktop helper" : "Allow desktop helper"}
      </button>
      {status?.access && (
        <p role="status">
          {status.version
            ? `Desktop helper ${status.version}`
            : "The desktop helper did not respond."}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
