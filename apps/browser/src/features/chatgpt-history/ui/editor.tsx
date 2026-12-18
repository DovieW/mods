import { useLayoutEffect, useRef, useState } from "react";
import { Input } from "../../../ui/input";
import { Trash2, X } from "lucide-react";
import { nameOf } from "../domain/views";
import type { Entry } from "../domain/library";
import * as port from "../adapters/library";
import type { Run } from "./data";

export type Editing = {
  kind: "edit" | "folder" | "rename" | "group";
  items: Entry[];
};
export function Editor({
  editing,
  profile,
  folders,
  run,
  dismiss,
}: {
  editing: Editing;
  profile: string;
  folders: string[];
  run: Run;
  dismiss: (folder?: string) => void;
}) {
  const { items, kind } = editing;
  const heading = {
    edit: "Title and notes",
    rename: "Rename folder",
    folder: "Move to folder",
    group: "Open in a tab group",
  }[kind];
  const item = items[0];
  const [folder, setFolder] = useState(
    kind === "group"
      ? item?.folder || "AI chats"
      : items.length === 1 || kind === "rename"
        ? (item?.folder ?? "")
        : "",
  );
  const [note, setNote] = useState(item?.note ?? "");
  const [custom, setCustom] = useState(item?.custom ?? "");
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => {
      el?.close();
    };
  }, []);
  if (!item) return null;
  return (
    <dialog
      ref={dialog}
      className="history-editor"
      aria-label={heading}
      onCancel={() => {
        dismiss();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const name = folder.trim();
          run(
            kind === "group"
              ? port.openMany(items, "group", name)
              : port.modify(
                  profile,
                  items,
                  kind === "edit"
                    ? { custom: custom.trim(), note: note.trim() }
                    : { folder: name },
                ),
          );
          dismiss(kind === "rename" ? name : undefined);
        }}
      >
        <header>
          <h2>{heading}</h2>
          <button
            type="button"
            className="history-icon"
            aria-label="Cancel"
            onClick={() => {
              dismiss();
            }}
          >
            <X size={16} />
          </button>
        </header>
        {kind === "edit" ? (
          <>
            <small>Site title · {item.title}</small>
            <label>
              Custom title
              <Input
                autoFocus
                placeholder={item.title}
                value={custom}
                maxLength={250}
                onChange={(e) => {
                  setCustom(e.target.value);
                }}
              />
            </label>
            <small>Only in Browser Mods. Both names are searchable.</small>
            <label>
              Personal notes
              <textarea
                rows={4}
                value={note}
                maxLength={1000}
                placeholder="Add keywords to find this chat later"
                onChange={(e) => {
                  setNote(e.target.value);
                }}
              />
            </label>
          </>
        ) : (
          <>
            <small>
              {items.length === 1
                ? nameOf(item)
                : String(items.length) + " selected"}
            </small>
            <label>
              {kind === "group" ? "Group name" : "Folder name"}
              <Input
                autoFocus
                value={folder}
                list={kind === "folder" ? "history-folders" : undefined}
                maxLength={60}
                onChange={(e) => {
                  setFolder(e.target.value);
                }}
              />
            </label>
            <datalist id="history-folders">
              {folders.map((name) => (
                <option value={name} key={name} />
              ))}
            </datalist>
            {kind !== "group" && (
              <small>Leave blank to remove from the folder.</small>
            )}
          </>
        )}
        <footer>
          {kind === "edit" && (
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    "Forget this link on this device and remove its organization from sync? Only its ID stays to block automatic re-import.",
                  )
                ) {
                  run(port.modify(profile, items, { hidden: true }));
                  dismiss();
                }
              }}
            >
              <Trash2 size={14} /> Forget
            </button>
          )}
          <button type="submit" className="history-primary">
            {kind === "group" ? "Open group" : "Save"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
