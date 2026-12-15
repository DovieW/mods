import { useEffect, useState } from "react";
import { Checkbox } from "./checkbox";

export function PageObserverToggle({
  label,
  description,
  read,
  enable,
}: {
  label: string;
  description: string;
  read: () => Promise<{ enabled: boolean; allowed: boolean }>;
  enable: (enabled: boolean) => Promise<void>;
}) {
  const [selection, setSelection] = useState<{
    enabled: boolean;
    allowed: boolean;
  }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    void read().then(
      ({ enabled, allowed }) => {
        if (active) setSelection({ enabled, allowed });
      },
      () => {
        if (active) setMessage("Could not load the setting.");
      },
    );
    return () => {
      active = false;
    };
  }, [read]);

  async function save(enabled: boolean) {
    setBusy(true);
    setMessage("");
    try {
      await enable(enabled);
      setSelection(await read());
      setMessage(enabled ? "Enabled for newly loaded pages." : "Disabled.");
    } catch (reason) {
      setMessage(
        reason instanceof Error
          ? reason.message
          : "Could not update the setting.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <label className="check">
        <Checkbox
          checked={selection?.enabled ?? false}
          disabled={busy || selection === undefined}
          onCheckedChange={(value) => {
            void save(value === true);
          }}
        />
        {label}
      </label>
      <p className="muted">{description}</p>
      {selection?.enabled && !selection.allowed && (
        <button type="button" disabled={busy} onClick={() => void save(true)}>
          Allow site access
        </button>
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}
