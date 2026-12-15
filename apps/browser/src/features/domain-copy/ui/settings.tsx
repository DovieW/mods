import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { rootDomainEnabled, setRootDomainEnabled } from "../adapters/menu";

export function RootDomainSettings() {
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void rootDomainEnabled().then(
      (value) => {
        if (current) setEnabled(value);
      },
      () => {
        if (current) setError("Could not read the context-menu setting.");
      },
    );
    return () => {
      current = false;
    };
  }, []);
  return (
    <section id="copy-root-domain" tabIndex={-1}>
      <label className="check">
        <Checkbox
          checked={enabled ?? false}
          disabled={enabled === undefined || busy}
          onCheckedChange={(checked) => {
            setBusy(true);
            setError("");
            void setRootDomainEnabled(checked === true)
              .then(
                () => {
                  setEnabled(checked === true);
                },
                () => {
                  setError(
                    "Could not update the context menu. Allow access and try again.",
                  );
                },
              )
              .finally(() => {
                setBusy(false);
              });
          }}
        />
        Show Copy Root Domain when I right-click a link
      </label>
      <p className="muted">
        For example, a link to docs.example.co.uk copies example.co.uk.
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
