import { useEffect, useState } from "react";
import { Checkbox } from "./checkbox";

export function OptionalSetting({
  id,
  label,
  description,
  read,
  write,
}: {
  id: string;
  label: string;
  description?: string;
  read: () => Promise<boolean>;
  write: (enabled: boolean) => Promise<void>;
}) {
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    void read().then(
      (value) => {
        if (mounted) setEnabled(value);
      },
      () => {
        if (mounted) setError("Couldn’t read this setting.");
      },
    );
    return () => {
      mounted = false;
    };
  }, [read]);
  async function change(value: boolean) {
    setError("");
    setBusy(true);
    try {
      await write(value);
      setEnabled(value);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn’t save this setting.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div id={id} tabIndex={-1}>
      <label className="check">
        <Checkbox
          checked={enabled ?? false}
          disabled={enabled === undefined || busy}
          onCheckedChange={(checked) => void change(checked === true)}
          aria-describedby={description ? id + "-description" : undefined}
        />
        {label}
      </label>
      {description && (
        <p className="muted" id={id + "-description"}>
          {description}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
