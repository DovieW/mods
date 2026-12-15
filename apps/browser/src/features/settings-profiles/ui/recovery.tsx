import { useEffect, useState } from "react";
import type { ProfileSnapshot } from "../../../core/settings-profiles/recovery";
import { profileOptions } from "../adapters/options";

export function ProfileRecovery({
  busy,
  recover,
}: {
  busy: boolean;
  recover: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [snapshots, setSnapshots] = useState<ProfileSnapshot[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    async function refresh() {
      try {
        const entries = await profileOptions.snapshots();
        if (active) {
          setSnapshots(entries);
          setError(false);
        }
      } catch {
        if (active) setError(true);
      }
    }
    const stop = profileOptions.watchSnapshots(() => void refresh());
    void refresh();
    return () => {
      active = false;
      stop();
    };
  }, [open]);

  return (
    <details
      className="settings-disclosure"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>Profile snapshots</summary>
      {open && (
        <>
          <p className="muted">
            This browser saves snapshots daily and before applying incoming
            Chrome Sync changes. Recovering creates a disabled, device-only
            profile you can review before enabling it.
          </p>
          {error ? (
            <p role="alert" className="error">
              Could not read profile snapshots.
            </p>
          ) : (
            <RecoveryHistory
              snapshots={snapshots}
              busy={busy}
              recover={recover}
            />
          )}
        </>
      )}
    </details>
  );
}

function RecoveryHistory({
  snapshots,
  busy,
  recover,
}: {
  snapshots: ProfileSnapshot[] | undefined;
  busy: boolean;
  recover: (id: string) => void;
}) {
  if (!snapshots?.length)
    return (
      <p role="status" className="muted">
        {snapshots ? "No profile snapshots yet." : "Loading snapshots…"}
      </p>
    );
  const groups = new Map<string, ProfileSnapshot[]>();
  for (const entry of snapshots) {
    const entries = groups.get(entry.profile.id);
    if (entries) entries.push(entry);
    else groups.set(entry.profile.id, [entry]);
  }
  return [...groups].map(([id, entries]) => (
    <details className="settings-disclosure" key={id}>
      <summary>{entries[0]?.profile.name}</summary>
      <ul className="custom-list">
        {entries.map((entry) => {
          const date = new Date(entry.time);
          const label = date.toLocaleString(undefined, {
            dateStyle: "medium",
            timeStyle: "short",
          });
          const reason = entry.reason === "daily" ? "Daily" : "Before sync";
          return (
            <li className="custom-row" key={entry.id}>
              <div>
                <time dateTime={date.toISOString()}>{label}</time>
                <small className="profile-sharing">{reason}</small>
              </div>
              <button
                type="button"
                disabled={busy}
                aria-label={`Recover a copy of ${entry.profile.name} from ${label} (${reason})`}
                onClick={() => {
                  recover(entry.id);
                }}
              >
                Recover a copy
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  ));
}
