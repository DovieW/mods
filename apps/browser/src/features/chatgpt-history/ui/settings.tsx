import { useState } from "react";
import { Select } from "../../../ui/select";
import { Checkbox } from "../../../ui/checkbox";
import { ArrowUpRight, Check, TriangleAlert } from "lucide-react";
import { commands, shortcuts, type Shortcut } from "../domain/views";
import { providers, sites, siteOf } from "../domain/providers";
import * as port from "../adapters/library";
import { useData, type Data, type Run } from "./data";

export function Guide({
  data,
  run,
  compact = false,
}: {
  data: Data;
  run: Run;
  compact?: boolean;
}) {
  return (
    <div className="history-sites">
      <p>
        Choose a site, then open its history or project pages. Only links and
        titles you load are collected. Open more of the site’s list to pick up
        older chats.
      </p>
      {providers.map((site) => {
        const { label, origin, start } = sites[site];
        const on = data.config.sites.includes(site);
        const granted = data.granted[site];
        const status = data.health[site];
        const count = data.items.filter((e) => siteOf(e.id) === site).length;
        return (
          <div className="history-site" key={site}>
            <label className="check">
              <Checkbox
                checked={on}
                onCheckedChange={(checked) => {
                  run(port.toggle(data.id, site, checked === true));
                }}
              />
              {compact ? label : "Collect " + label + " links"}
            </label>
            {on && !granted ? (
              <button
                onClick={() => {
                  run(port.toggle(data.id, site, true));
                }}
              >
                Allow {label} access
              </button>
            ) : (
              <a href={origin + start} target="_blank" rel="noreferrer">
                Open {label} <ArrowUpRight size={14} />
              </a>
            )}
            {!compact && (
              <small>
                {on && granted && status ? (
                  <Check size={14} />
                ) : on ? (
                  <TriangleAlert size={14} />
                ) : null}
                {count} saved ·{" "}
                {!on
                  ? "Paused"
                  : !granted
                    ? "Access needed"
                    : !status
                      ? "Waiting for a page"
                      : `Last scan ${new Date(status.at).toLocaleString()} · ${status.count} visible links`}
              </small>
            )}
          </div>
        );
      })}
    </div>
  );
}
export function HistorySettings() {
  const { data, error, run } = useData(true);
  const [status, setStatus] = useState("");
  if (!data) return <p role="status">{error || "Loading history settings…"}</p>;
  const projects = data.items.filter((e) => e.id.startsWith("p:")).length;
  const { config, id } = data;
  return (
    <section className="history-options">
      <p>
        Search {data.items.length - projects} chats · {projects} projects in
        this Mods profile. Message text and incognito tabs stay out.
      </p>
      <div className="history-options-actions">
        <button
          onClick={() => {
            run(port.library());
          }}
        >
          Open library
        </button>
        <button
          onClick={() => {
            run(port.library(data.windowId));
          }}
        >
          Open sidebar
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <h3 id="chat-history" tabIndex={-1}>
        Collection health
      </h3>
      <Guide data={data} run={run} />
      <h3 id="history-search" tabIndex={-1}>
        Search and navigation
      </h3>
      <label className="check">
        <Checkbox
          checked={config.key}
          onCheckedChange={(v) => {
            run(port.configure(id, { key: v === true }));
          }}
        />
        Use Ctrl+K for AI Chat History on ChatGPT
      </label>
      <p>
        With ChatGPT collection on, use the ChatGPT search button in the palette
        to open native search. From any tab, type <kbd>ai</kbd> or{" "}
        <kbd>gpt</kbd> and a space in the command palette.
      </p>
      <label className="check">
        <Checkbox
          checked={config.remember}
          onCheckedChange={(v) => {
            run(port.configure(id, { remember: v === true }));
          }}
        />
        Remember scroll position
      </label>
      <p>
        Click or press Enter to switch to an open tab or reuse this one. Hold
        Ctrl for a nearby copy, Ctrl+Shift for the end of the window, or Shift
        for a new window. Use ↑ and ↓ to move, Ctrl+Space to select and / to
        search.
      </p>
      <h3 id="history-shortcuts" tabIndex={-1}>
        Keyboard shortcuts
      </h3>
      <p>
        Choose an action for each shortcut, then assign its keys in Chrome.
        “Search ChatGPT in the palette” works from any regular tab. The Ctrl+K
        setting above only affects ChatGPT.
      </p>
      {commands.map((command, i) => (
        <div key={command} className="history-binding">
          <span>AI Chat History {i + 1}</span>
          <Select
            aria-label={"History shortcut " + String(i + 1)}
            value={config.shortcuts[i] ?? "sidebar"}
            options={Object.entries(shortcuts)}
            onValueChange={(value) => {
              const next = [...config.shortcuts];
              next[i] = value as Shortcut;
              run(port.configure(id, { shortcuts: next }));
            }}
          />
          <kbd>{data.keys?.[command] || "Unassigned"}</kbd>
        </div>
      ))}
      <button
        onClick={() => {
          run(port.shortcutSettings());
        }}
      >
        Assign keys in Chrome
      </button>
      <h3 id="history-sync" tabIndex={-1}>
        Sync organization
      </h3>
      <label className="check">
        <Checkbox
          checked={config.sync}
          disabled={!data.shared && !config.sync}
          onCheckedChange={(v) => {
            run(port.configure(id, { sync: v === true }));
          }}
        />
        Sync my organized links and saved searches
      </label>
      <p>
        Enable this on each device using the same shared Mods profile. Chrome
        Sync stores titles and links you pin, file, rename, annotate or archive,
        including your notes, folders and pin order. Unfiled browsing history,
        visits, account labels and account-specific searches stay here.
      </p>
      {!data.shared && (
        <p>
          Turn on Chrome Sync for this profile in{" "}
          <a href="#Profiles">Profiles</a> first.
        </p>
      )}
      {data.shared && config.sync && (
        <p role="status">
          {data.status?.error ||
            (data.status
              ? "Last checked " + new Date(data.status.at).toLocaleString()
              : "Checking sync…")}{" "}
          <button
            onClick={() => {
              run(port.synchronize(id));
            }}
          >
            Sync now
          </button>
        </p>
      )}
      <a href="#Browser%20Sync">See Browser Sync storage</a>
      <h3 id="history-backup" tabIndex={-1}>
        Import and backup
      </h3>
      <p>
        Import once from Chrome history across all four sites. JSON backups
        include previous titles, folders, notes and saved searches. Restoring
        only adds missing items.
      </p>
      <div className="history-options-actions">
        <button
          onClick={() => {
            run(
              port.importChrome(id).then((n) => {
                setStatus(String(n) + " matching links found.");
              }),
            );
          }}
        >
          Import from Chrome history
        </button>
        <button
          onClick={() => {
            port.backup(data.items, data.searches);
          }}
        >
          Export JSON
        </button>
      </div>
      <label>
        Restore backup{" "}
        <input
          type="file"
          accept=".json"
          onChange={(e) => {
            const input = e.currentTarget,
              file = input.files?.[0];
            if (file)
              run(
                port.restore(id, file).then(() => {
                  setStatus("Backup merged.");
                }),
              );
            input.value = "";
          }}
        />
      </label>
      <p role="status">{error || status}</p>
      <button
        onClick={() => {
          if (
            window.confirm(
              "Pause collection and sync, then permanently clear this profile’s local history, pins, folders, notes and saved searches? Synced items remain in Chrome Sync.",
            )
          )
            run(port.clear(id));
        }}
      >
        Clear history and pause
      </button>
    </section>
  );
}
