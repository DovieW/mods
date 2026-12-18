import { useState, type ReactNode } from "react";
import { Content, Portal, Root, Trigger } from "@radix-ui/react-popover";
import {
  ArrowDownWideNarrow,
  ChevronDown,
  Bookmark,
  SlidersHorizontal,
  Trash2,
  Check,
} from "lucide-react";
import { Input } from "../../../ui/input";
import { Checkbox } from "../../../ui/checkbox";
import { filters, orders, fresh, type View } from "../domain/views";
import { providers, sites } from "../domain/providers";
import * as port from "../adapters/library";
import type { Data, Run } from "./data";

type Choice = readonly [string, string];
type Change = (patch: Partial<View>) => void;
function Pop({
  label,
  trigger,
  children,
  active = false,
  wide = false,
}: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  active?: boolean;
  wide?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Root open={open} onOpenChange={setOpen}>
      <Trigger asChild>
        <button
          aria-label={label}
          title={label}
          className={wide ? "history-picker" : "history-icon"}
          data-active={active}
        >
          {trigger}
        </button>
      </Trigger>
      <Portal>
        <Content
          className="history-pop"
          sideOffset={5}
          align={wide ? "start" : "end"}
          collisionPadding={8}
          aria-label={label}
        >
          {children(() => {
            setOpen(false);
          })}
        </Content>
      </Portal>
    </Root>
  );
}
function Choices({
  list,
  value,
  choose,
}: {
  list: readonly Choice[];
  value: string;
  choose: (key: string) => void;
}) {
  return (
    <div className="history-choices">
      {list.map(([key, label]) => (
        <button
          key={key}
          aria-pressed={value === key}
          onClick={() => {
            choose(key);
          }}
        >
          {label}
          {key === value && <Check size={14} />}
        </button>
      ))}
    </div>
  );
}
function Finder({
  list,
  value,
  choose,
  label,
  tail,
}: {
  list: Choice[];
  value: string;
  choose: (key: string) => void;
  label: string;
  tail?: ReactNode;
}) {
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(60);
  const matches = list.filter(([, name]) =>
    name.toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <>
      <Input
        autoFocus
        type="search"
        aria-label={"Search " + label}
        placeholder={"Search " + label}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setLimit(60);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && matches[0]) {
            e.preventDefault();
            choose(matches[0][0]);
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            e.currentTarget.parentElement
              ?.querySelector<HTMLButtonElement>("button")
              ?.focus();
          }
        }}
      />
      <Choices list={matches.slice(0, limit)} value={value} choose={choose} />
      {!matches.length && <p>No matches</p>}
      {matches.length > limit && (
        <button
          onClick={() => {
            setLimit(limit + 60);
          }}
        >
          More matches
        </button>
      )}
      {tail}
    </>
  );
}
export function Pickers({
  view,
  change,
  folders,
  projects,
  rename,
}: {
  view: View;
  change: Change;
  folders: string[];
  projects: Choice[];
  rename: () => void;
}) {
  const folderOptions: Choice[] = [
    ["", "All folders"],
    ["f:", "Unfiled"],
    ...folders.map((f) => ["f:" + f, f] as const),
  ];
  const projectOptions: Choice[] = [
    ["", "All projects"],
    ["none", "No project"],
    ...projects,
  ];
  return (
    <div className="history-pickers">
      <Pop
        wide
        label="Project"
        active={!!view.project}
        trigger={
          <>
            <span>
              {projectOptions.find(([key]) => key === view.project)?.[1] ??
                "Unknown project"}
            </span>
            <ChevronDown size={14} />
          </>
        }
      >
        {(close) => (
          <Finder
            list={projectOptions}
            value={view.project}
            label="projects"
            choose={(project) => {
              change({
                project,
                ...(view.group === "projects" ? { group: "chats" } : {}),
              });
              close();
            }}
          />
        )}
      </Pop>
      <Pop
        wide
        label="Local folder"
        active={!!view.folder}
        trigger={
          <>
            <span>
              {folderOptions.find(([key]) => key === view.folder)?.[1] ??
                "Unknown folder"}
            </span>
            <ChevronDown size={14} />
          </>
        }
      >
        {(close) => (
          <Finder
            list={folderOptions}
            value={view.folder}
            label="folders"
            choose={(folder) => {
              change({ folder });
              close();
            }}
            tail={
              view.folder.length > 2 ? (
                <button
                  onClick={() => {
                    close();
                    rename();
                  }}
                >
                  Rename folder
                </button>
              ) : null
            }
          />
        )}
      </Pop>
    </div>
  );
}
export function SavedSearches({
  data,
  view,
  change,
  run,
}: {
  data: Data;
  view: View;
  change: Change;
  run: Run;
}) {
  const [name, setName] = useState("");
  return (
    <Pop label="Saved searches" trigger={<Bookmark size={16} />}>
      {(close) => (
        <>
          <strong>Saved searches</strong>
          {data.searches.map((s) => (
            <div className="history-saved" key={s.id}>
              <button
                onClick={() => {
                  change(s.view);
                  close();
                }}
              >
                {s.name}
              </button>
              <button
                title={"Delete " + s.name}
                aria-label={"Delete " + s.name}
                onClick={() => {
                  run(port.saveSearch(data.id, "", fresh, s.id));
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(port.saveSearch(data.id, name, view));
              setName("");
              close();
            }}
          >
            <label>
              Name this search
              <Input
                value={name}
                maxLength={80}
                placeholder="e.g. Open work chats"
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </label>
            <button disabled={!name.trim()}>Save current search</button>
          </form>
          {view.account && (
            <small>Account-specific searches stay on this device.</small>
          )}
        </>
      )}
    </Pop>
  );
}
export function Filters({
  view,
  change,
  accounts,
}: {
  view: View;
  change: Change;
  accounts: string[];
}) {
  const label = "Sort by " + orders[view.sort];
  return (
    <>
      <Pop
        label="Filters"
        active={
          !!(
            view.site ||
            view.date ||
            view.account ||
            view.related ||
            view.group !== "all"
          )
        }
        trigger={<SlidersHorizontal size={17} />}
      >
        {(close) => (
          <>
            <strong>Provider</strong>
            <div className="history-pills">
              <button
                aria-pressed={!view.site}
                onClick={() => {
                  change({ site: "", account: "", project: "" });
                }}
              >
                All sites
              </button>
              {providers.map((site) => (
                <button
                  key={site}
                  aria-pressed={view.site === site}
                  onClick={() => {
                    change({ site, account: "", project: "" });
                  }}
                >
                  {sites[site].label}
                </button>
              ))}
            </div>
            {accounts.length > 0 && (
              <>
                <strong>Account</strong>
                <Choices
                  list={[
                    ["", "All accounts"],
                    ...accounts.map((a) => [a, a] as const),
                  ]}
                  value={view.account}
                  choose={(account) => {
                    change({ account });
                  }}
                />
              </>
            )}
            <strong>Show</strong>
            <div className="history-pills">
              {(Object.keys(filters) as View["group"][]).map((group) => (
                <button
                  key={group}
                  aria-pressed={view.group === group}
                  onClick={() => {
                    change({
                      group,
                      ...(group === "projects" ? { project: "" } : {}),
                      ...(group === "unfiled" ? { folder: "" } : {}),
                      ...(group === "closed" ? { sort: "closed" } : {}),
                    });
                    close();
                  }}
                >
                  {filters[group]}
                </button>
              ))}
            </div>
            <label>
              Opened since
              <Input
                type="date"
                value={view.date}
                onChange={(e) => {
                  change({ date: e.target.value });
                }}
              />
            </label>
            <label className="check">
              <Checkbox
                checked={view.related}
                onCheckedChange={(v) => {
                  change({ related: v === true });
                }}
              />{" "}
              Include related words
            </label>
            <small>
              Match synonyms and terms that often appear together. Use quotes
              for an exact phrase.
            </small>
            <button
              onClick={() => {
                change({ ...fresh, query: view.query });
                close();
              }}
            >
              Clear filters
            </button>
          </>
        )}
      </Pop>
      <Pop
        label={label}
        active={view.sort !== "opened"}
        trigger={<ArrowDownWideNarrow size={18} />}
      >
        {(close) => (
          <>
            <strong>Sort by</strong>
            <Choices
              list={Object.entries(orders)}
              value={view.sort}
              choose={(key) => {
                change({ sort: key as View["sort"] });
                close();
              }}
            />
          </>
        )}
      </Pop>
    </>
  );
}
