import { useEffect, useState } from "react";
import { Checkbox } from "../../../ui/checkbox";
import {
  workspaceStatus,
  workspaceContext,
  clearWorkspace,
} from "../adapters/workspace";
import type { Controls } from "../adapters/controls";

export function WorkspaceSettings({
  enabled,
  network,
  save,
}: {
  enabled: boolean;
  network: boolean;
  save: (change: Partial<Controls>) => Promise<void>;
}) {
  const [summary, setSummary] = useState("");
  const [pending, setPending] =
    useState<Awaited<ReturnType<typeof workspaceContext>>>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void workspaceStatus()
      .then((status) => {
        if (!alive) return;
        const sync = status.shared
          ? !status.available
            ? "Sync unavailable. Keeping steps on this device."
            : status.pending
              ? `${status.pending} waiting for sync.`
              : "Chrome Sync for this profile."
          : "Only on this device.";
        setSummary(
          enabled
            ? `${status.count} saved ${status.count === 1 ? "workflow" : "workflows"}. ${status.scripts} Python ${status.scripts === 1 ? "script" : "scripts"}. ${sync}`
            : "Workflow memory is off. Saved steps are kept until cleared.",
        );
      })
      .catch(() => {
        if (alive) setSummary("Could not read this profile’s workspace.");
      });
    return () => {
      alive = false;
    };
  }, [enabled, busy]);
  return (
    <fieldset>
      <legend>Assistant workspace</legend>
      <label className="assistant-line">
        <Checkbox
          checked={enabled}
          onCheckedChange={(value) => void save({ memory: value === true })}
        />
        Remember successful browser steps and parsing scripts
      </label>
      <p className="muted">
        The Assistant finds matching controls again and asks for fresh inputs
        when needed. Shared profiles sync steps, reusable parsing scripts and
        hashed identifiers. Only reusable Python with recognized parsing terms
        is saved. Form values, script parameters, page text and credentials stay
        out of workspace memory.
      </p>
      <p role="status">{summary}</p>
      {pending ? (
        <div>
          <p>
            Clear the saved steps and Python scripts for this profile{" "}
            {pending.shared ? "on every synced device" : "on this device"}?
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void clearWorkspace(pending)
                .then(() => {
                  setPending(undefined);
                })
                .catch(() => {
                  setSummary(
                    "Could not clear this workspace. Check Chrome Sync and try again.",
                  );
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
          >
            Clear saved steps
          </button>{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setPending(undefined);
            }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() =>
            void workspaceContext()
              .then(setPending)
              .catch(() => {
                setSummary("Profile unavailable.");
              })
          }
        >
          Clear workspace…
        </button>
      )}
      <label className="assistant-line">
        <Checkbox
          checked={network}
          onCheckedChange={(value) =>
            void save({ workspaceNetwork: value === true })
          }
        />
        Allow network access for Codex workspace commands
      </label>
      <p className="muted">
        Applies to Workspace write on this device. Browser tools and model
        requests use their own access. Full system access is unrestricted.
      </p>
    </fieldset>
  );
}
