import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import {
  readRestoredTabsSettings,
  savePauseRestoredTabs,
  setRestoredWindowAccess,
  watchRestoredTabsSettings,
} from "../adapters/restored-tabs-settings";

export function PauseRestoredTabsSettings({
  rulesHref,
}: {
  rulesHref: string;
}) {
  const [settings, setSettings] =
    useState<Awaited<ReturnType<typeof readRestoredTabsSettings>>>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    let active = true;
    let revision = 0;
    async function refresh() {
      const current = ++revision;
      try {
        const result = await readRestoredTabsSettings();
        if (active && revision === current) setSettings(result);
      } catch {
        if (active && revision === current)
          setFeedback("Could not read restore settings.");
      }
    }
    const unwatch = watchRestoredTabsSettings(() => void refresh());
    void refresh();
    return () => {
      active = false;
      unwatch();
    };
  }, []);

  async function save(enabled: boolean) {
    setBusy(true);
    setFeedback("");
    try {
      await savePauseRestoredTabs(enabled);
    } catch {
      setFeedback("Could not save restore settings.");
    } finally {
      setBusy(false);
    }
  }

  async function changeAccess(allow: boolean) {
    setBusy(true);
    setFeedback("");
    try {
      const changed = await setRestoredWindowAccess(allow);
      if (allow && !changed)
        setFeedback(
          "Window access was declined. Startup pausing is still available.",
        );
      if (!allow && !changed)
        setFeedback("Could not remove recently closed window access.");
    } catch {
      setFeedback("Could not change recently closed window access.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="pause-restored-tabs">
      <h3 id="pause-restored-tabs" tabIndex={-1}>
        Tab restore
      </h3>
      <label className="check">
        <Checkbox
          aria-describedby="pause-restored-tabs-help"
          checked={settings?.enabled === true}
          disabled={!settings || busy}
          onCheckedChange={(checked) => void save(checked === true)}
        />
        Pause restored tabs
      </label>
      <p id="pause-restored-tabs-help" className="muted">
        When Chrome restores your tabs at startup, pause web pages until you
        select <strong>Load page</strong>. Some requests can start before Chrome
        hands control to Browser Mods.
      </p>
      <p>
        Set exceptions with <strong>Load immediately on restore</strong> in{" "}
        <a href={rulesHref}>URL rules</a>.
      </p>
      {(settings?.enabled || settings?.windowAccess) && (
        <>
          <p className="muted" id="restored-window-access-help">
            Optional access also lets Browser Mods pause tabs when Chrome
            reopens a recently closed window it can identify.
          </p>
          <button
            type="button"
            aria-describedby="restored-window-access-help"
            disabled={busy}
            onClick={() => void changeAccess(!settings.windowAccess)}
          >
            {settings.windowAccess
              ? "Remove recently closed window access"
              : "Allow recently closed window access"}
          </button>
        </>
      )}
      {feedback && <p role="status">{feedback}</p>}
    </section>
  );
}
