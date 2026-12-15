import { useEffect, useState } from "react";
import { CHATGPT_ATTACHMENT_COMMAND } from "../../../contracts/chatgpt-screenshot";
import { commandErrorMessage } from "../../../core/actions/errors";
import type { ActionLogEntry } from "../../../core/actions/logs";
import { Select } from "../../../ui/select";
import type { WorkspacePort } from "../adapters/browser";

const pageSize = 30;

export function Logs({ port }: { port: WorkspacePort }) {
  const [entries, setEntries] = useState<ActionLogEntry[]>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [filter, setFilter] = useState("all");
  const [visible, setVisible] = useState(pageSize);

  useEffect(
    () =>
      port.watchLogs(setEntries, () => {
        setLoadFailed(true);
      }),
    [port],
  );

  const matches = entries?.filter(
    (entry) => filter === "all" || entry.level === "error",
  );
  return (
    <section aria-labelledby="action-logs">
      <p className="muted">
        Recent Browser Mods events on this device. Up to 200 entries from the
        last seven days.
      </p>
      <div className="field">
        <label htmlFor="logs-filter">Level</label>
        <Select
          id="logs-filter"
          value={filter}
          onValueChange={(value) => {
            setFilter(value);
            setVisible(pageSize);
          }}
          options={[
            ["all", "All events"],
            ["error", "Errors only"],
          ]}
        />
      </div>
      {!matches ? (
        <p role="status">
          {loadFailed ? "Could not read the log." : "Loading logs…"}
        </p>
      ) : matches.length === 0 ? (
        <p role="status">
          {filter === "error" ? "No recent errors." : "No recent events."}
        </p>
      ) : (
        <>
          <ul className="action-log">
            {matches.slice(0, visible).map((entry, index) => (
              <li key={`${entry.at}:${entry.action}:${index}`}>
                <div>
                  <strong>{entry.level === "error" ? "Error" : "Info"}</strong>
                  {" · "}
                  {entry.source === "assistant" ? "Assistant · " : ""}
                  <code>
                    {entry.action === "chatgpt-browser"
                      ? "ChatGPT browser attachment"
                      : entry.action}
                  </code>
                  <time
                    className="muted"
                    dateTime={new Date(entry.at).toISOString()}
                  >
                    {new Date(entry.at).toLocaleString()}
                  </time>
                </div>
                <p>
                  {entry.level === "error"
                    ? commandErrorMessage(entry.code)
                    : entry.action === CHATGPT_ATTACHMENT_COMMAND
                      ? "Screenshot command completed."
                      : ["meeting-notes", "voice-notes"].includes(entry.action)
                        ? "Run completed."
                        : "Command completed."}
                </p>
                {entry.level === "error" && (
                  <small className="muted">
                    <code>{entry.code}</code>
                  </small>
                )}
              </li>
            ))}
          </ul>
          {visible < matches.length && (
            <button
              onClick={() => {
                setVisible(visible + pageSize);
              }}
            >
              Show more
            </button>
          )}
        </>
      )}
    </section>
  );
}
