import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Copy,
  FolderInput,
  FolderOpen,
  Info,
  Pin,
  PinOff,
  X,
  Check,
  Ellipsis,
} from "lucide-react";
import { Content, Portal, Root, Trigger } from "@radix-ui/react-popover";
import { nameOf, disposition, tabState, type Place } from "../domain/views";
import { sites, siteOf } from "../domain/providers";
import type { Entry } from "../domain/library";
import * as port from "../adapters/library";
import type { Run } from "./data";

const format = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});
const full = (time?: number) =>
  time
    ? new Date(time).toLocaleString(undefined, {
        dateStyle: "full",
        timeStyle: "short",
      })
    : "Unknown";
function date(item: Entry, closed: boolean) {
  const time =
    (closed && item.closed) || item.updated || item.opened || item.first;
  const label =
    closed && item.closed
      ? "Closed"
      : item.updated
        ? "Updated"
        : item.opened
          ? "Opened"
          : "First seen";
  return {
    value: time
      ? format.format(time) +
        (new Date(time).getFullYear() !== new Date().getFullYear()
          ? " " + String(new Date(time).getFullYear())
          : "")
      : "",
    description: label + " · " + full(time),
  };
}
const status = {
  current: "Active tab",
  here: "Open in this window",
  elsewhere: "Open in another window",
  none: "",
};
export type Action = (
  kind: "edit" | "folder" | "browse" | "previous" | "next",
  item: Entry,
) => void;
type Props = {
  entry: Entry;
  project: Entry | undefined;
  ordinal: number;
  selected: boolean;
  checked: boolean;
  compact: boolean;
  tabs: readonly Place[];
  windowId: number | undefined;
  profile: string;
  closed: boolean;
  onSelect: (extend: boolean) => void;
  onAction: Action;
  run: Run;
  onStart: () => void;
  onEnd: () => void;
  onDropBefore: () => void;
};
export function HistoryItem({
  entry: e,
  project,
  ordinal,
  selected,
  checked,
  compact,
  tabs,
  windowId,
  profile,
  closed,
  onSelect,
  onAction,
  run,
  onStart,
  onEnd,
  onDropBefore,
}: Props) {
  const isProject = e.id.startsWith("p:");
  const state = tabState(tabs, windowId);
  const extra =
    tabs.length > 1 ? " · " + String(tabs.length) + " open tabs" : "";
  const openHint = status[state] + extra;
  const provider = sites[siteOf(e.id)].label;
  const meta = [
    provider,
    isProject
      ? "Project"
      : project
        ? nameOf(project)
        : e.project
          ? "Project chat"
          : "",
    e.folder,
  ]
    .filter(Boolean)
    .join(" · ");
  const info = [
    provider + " · " + e.title,
    "Created · " + full(e.created),
    "Updated · " + full(e.updated),
    "Opened · " + full(e.opened),
    "Last closed · " + full(e.closed),
    "First seen · " + full(e.first),
    e.aliases.length ? "Previous titles · " + e.aliases.join(" / ") : "",
    e.account,
    String(e.visits) + " visits",
    "Edit title and notes",
  ]
    .filter(Boolean)
    .join("\n");
  const when = date(e, closed);
  const pin = e.pin ? "Unpin" : "Pin";
  const archive = e.archived ? "Restore from archive" : "Archive";
  const duplicate =
    "Close newest duplicate · " + String(tabs.length) + " tabs open";
  const close =
    tabs.length > 1
      ? "Close all " + String(tabs.length) + " tabs"
      : "Close tab";
  const actions = (
    <>
      {tabs.length > 1 && (
        <button
          className="history-duplicate"
          title={duplicate}
          aria-label={duplicate}
          onClick={() => {
            run(port.close(e, true));
          }}
        >
          <Copy size={15} />
        </button>
      )}
      {tabs.length > 0 && (
        <button
          title={close}
          aria-label={close}
          onClick={() => {
            run(port.close(e, false));
          }}
        >
          <X size={16} />
        </button>
      )}
      {isProject && (
        <button
          title="Browse project chats"
          aria-label="Browse project chats"
          onClick={() => {
            onAction("browse", e);
          }}
        >
          <FolderOpen size={15} />
        </button>
      )}
      <button
        aria-label={pin}
        title={pin}
        aria-pressed={e.pin}
        onClick={() => {
          run(port.modify(profile, [e], { pin: !e.pin }));
        }}
      >
        {e.pin ? <PinOff size={15} /> : <Pin size={15} />}
      </button>
      <button
        aria-label="Move to folder"
        title="Move to folder"
        onClick={() => {
          onAction("folder", e);
        }}
      >
        <FolderInput size={15} />
      </button>
      <button
        aria-label={archive}
        title={archive}
        onClick={() => {
          run(port.modify(profile, [e], { archived: !e.archived }));
        }}
      >
        {e.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
      </button>
      <button
        aria-label="Edit title and notes"
        title={info}
        onClick={() => {
          onAction("edit", e);
        }}
      >
        <Info size={15} />
      </button>
    </>
  );
  return (
    <article
      id={"hit-" + String(ordinal)}
      data-selected={selected}
      data-checked={checked}
      className={compact ? "history-pin" : "history-row"}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-mods-history", "move");
        onStart();
      }}
      onDragEnd={onEnd}
      onDragOver={(event) => {
        if (compact) event.preventDefault();
      }}
      onDrop={(event) => {
        if (compact) {
          event.stopPropagation();
          event.preventDefault();
          onDropBefore();
        }
      }}
    >
      <span
        className="history-indicator"
        data-place={state}
        role={openHint ? "img" : undefined}
        aria-label={openHint || undefined}
        title={openHint}
      />
      <button
        className="history-select"
        role="checkbox"
        aria-label={"Select " + nameOf(e)}
        aria-checked={checked}
        title="Select · Shift selects a range"
        onClick={(event) => {
          onSelect(event.shiftKey);
        }}
      >
        {checked && <Check size={12} />}
      </button>
      <button
        className="history-link"
        title={[nameOf(e), openHint, compact ? info : ""]
          .filter(Boolean)
          .join("\n")}
        onClick={(event) => {
          run(port.open(e, disposition(event)));
        }}
      >
        <strong>{nameOf(e)}</strong>
        {!compact && (
          <span className="history-meta">
            <small>{meta}</small>
            <small title={when.description}>{when.value}</small>
          </span>
        )}
      </button>
      {compact ? (
        <Root>
          <Trigger asChild>
            <button
              className="history-more"
              aria-label={"Actions for " + nameOf(e)}
              title={info}
            >
              <Ellipsis size={16} />
            </button>
          </Trigger>
          <Portal>
            <Content
              aria-label="Pinned actions"
              className="history-pin-actions"
              sideOffset={5}
              collisionPadding={8}
            >
              <button
                title="Move earlier"
                aria-label="Move earlier"
                onClick={() => {
                  onAction("previous", e);
                }}
              >
                <ArrowLeft size={15} />
              </button>
              <button
                title="Move later"
                aria-label="Move later"
                onClick={() => {
                  onAction("next", e);
                }}
              >
                <ArrowRight size={15} />
              </button>
              {actions}
            </Content>
          </Portal>
        </Root>
      ) : (
        <div className="history-actions">{actions}</div>
      )}
    </article>
  );
}
