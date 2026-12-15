import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import { Input } from "../../../ui/input";
import { getLoadSettings, saveLoadSettings } from "../adapters/settings";
import { loadDefaults } from "../domain/settings";

export function TabLoadSettings() {
  const [draft, setDraft] = useState<typeof loadDefaults>();
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    let current = true;
    void getLoadSettings().then(
      (settings) => {
        if (current) setDraft(settings);
      },
      () => {
        if (current) setFeedback("Couldn’t read tab-loading settings.");
      },
    );
    return () => {
      current = false;
    };
  }, []);
  return (
    <section aria-labelledby="tab-load-protection">
      <h3 id="tab-load-protection" tabIndex={-1}>
        Tab-load protection
      </h3>
      <p className="muted">
        Queue background links opened by Browser Mods and background tab reloads
        when Chrome is busy.
      </p>
      {draft && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setSaving(true);
            setFeedback("");
            void saveLoadSettings(draft)
              .then(
                () => {
                  setFeedback("Saved tab-loading settings.");
                },
                () => {
                  setFeedback("Couldn’t save tab-loading settings.");
                },
              )
              .finally(() => {
                setSaving(false);
              });
          }}
        >
          <fieldset className="inline-tab-settings" disabled={saving}>
            <label className="check">
              <Checkbox
                checked={draft.enabled}
                disabled={saving}
                onCheckedChange={(enabled) => {
                  setDraft({ ...draft, enabled: enabled === true });
                }}
              />
              Limit simultaneous page loads
            </label>
            <div className="settings-actions">
              <label className="field">
                Simultaneous loads
                <Input
                  required
                  type="number"
                  min="1"
                  max="20"
                  step="1"
                  value={Number.isNaN(draft.limit) ? "" : draft.limit}
                  onChange={(event) => {
                    setDraft({
                      ...draft,
                      limit: event.currentTarget.valueAsNumber,
                    });
                  }}
                />
              </label>
              <label className="field">
                Pause at the limit (seconds)
                <Input
                  required
                  type="number"
                  min="0"
                  max="120"
                  step="1"
                  value={Number.isNaN(draft.pause) ? "" : draft.pause}
                  onChange={(event) => {
                    setDraft({
                      ...draft,
                      pause: event.currentTarget.valueAsNumber,
                    });
                  }}
                />
              </label>
            </div>
            <button type="submit">Save tab-loading settings</button>
          </fieldset>
        </form>
      )}
      {feedback && <p role="status">{feedback}</p>}
    </section>
  );
}
